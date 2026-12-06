import type { Context } from '.keystone/types'
import { randomUUID } from 'node:crypto'
import { isHumanIdentitySession } from '../access'
import { prismaWithoutGraphQLErrorConversion, runSerializableTransaction } from '../lib/transactions'
import { sha256Digest } from '../lib/digests'
import { recordAuditEvent } from './workflow-helpers'
import { CONSULTATION_PAYMENT_WINDOW_MS, consultationPaymentKey, consultationPaymentState, reconcileOpenConsultationCheckouts, releaseUnpaidConsultations } from './consultationPayments'
import { assertCurrentCommandActor } from './command-authority'
import { adversePartyContact, normalizeConflictTerm, parseAdversePartyNames, splitPersonName } from './intakeWorkflows'
import { loadActiveHumanSession } from '../lib/machine-auth'
import { sendConsultationEmail } from '../lib/mail'
import {
  FIRST_CONTACT_ACKNOWLEDGMENT,
  FirstContactValidationError,
  firstContactVersion,
  hasNamedOpposingParty,
  validateFirstContact,
} from '../../storefront/lib/first-contact'

type AdmittedFirm = { firm: any; mode: 'live'; policy: any }

/**
 * Public customer admission for exactly one active firm deployment, only
 * through its operator-published PublicSitePolicy (privacy notice for accounts,
 * first-contact notice for booking).
 */
/** Servicing accepted records is not admission to new business. The deployment
 * guard still applies; public policy toggles do not erase
 * a verified account's accepted history or original command receipt. */
async function servicingFirm(tx: any) {
  await tx.$executeRaw`SELECT id FROM "Firm" WHERE status = 'active' ORDER BY id FOR SHARE`
  const firms = await tx.firm.findMany({ where: { status: 'active' }, take: 2 })
  if (firms.length !== 1) return null
  const firm = firms[0]
  return firm
}
async function publicFirm(tx: any, capability: 'accounts' | 'booking'): Promise<AdmittedFirm | null> {
  const firm = await servicingFirm(tx)
  if (!firm) return null
  const policy = await tx.publicSitePolicy.findFirst({ where: { firmId: firm.id, status: 'published' } })
  if (!policy?.publicAccountsEnabled || !String(policy.privacyNotice ?? '').trim()) return null
  if (capability === 'booking' && (!policy.publicBookingEnabled || !String(policy.firstContactNotice ?? '').trim())) return null
  return { firm, mode: 'live', policy }
}
async function account(tx: any, context: Context) {
  const session = context.session
  if (!isHumanIdentitySession(session) || session.listKey !== 'User') throw new Error('Sign in to your account.')
  await tx.$executeRaw`SELECT id FROM "User" WHERE id = ${session.itemId} FOR SHARE`
  const user = await tx.user.findUnique({ where: { id: session.itemId }, select: { id: true, name: true, email: true, status: true } })
  if (!user || user.status !== 'active') throw new Error('Sign in to your account.')
  return user
}
function dto(row: any, payment: any = null) {
  return { id: row.id, serviceTitle: row.serviceTitle, feeMinor: row.feeMinor, currencyCode: row.currencyCode, status: row.status, startsAt: row.startsAt?.toISOString() ?? null, endsAt: row.endsAt?.toISOString() ?? null, timezone: row.timezone || 'UTC', paymentState: consultationPaymentState(row, payment), hostName: row.host?.name ?? null, location: row.location || null, paidAt: payment?.capturedAt?.toISOString?.() ?? null, payBy: consultationPaymentState(row, payment) === 'due' && row.createdAt ? new Date(row.createdAt.getTime() + CONSULTATION_PAYMENT_WINDOW_MS).toISOString() : null }
}
/** Customer DTOs carry the consultation-fee payment state (none/due/paid/refunded/expired). */
async function withPayments(tx: any, rows: any[]) {
  const paid = rows.filter((row) => row.feeMinor > 0)
  const payments = paid.length ? await tx.payment.findMany({ where: { firmId: paid[0].firmId, idempotencyKey: { in: paid.map((row) => consultationPaymentKey(row.id)) } }, select: { idempotencyKey: true, status: true, amountMinor: true, refundedMinor: true, capturedAt: true } }) : []
  const byKey = new Map(payments.map((payment: any) => [payment.idempotencyKey, payment]))
  return rows.map((row) => dto(row, byKey.get(consultationPaymentKey(row.id)) ?? null))
}

const serviceSelect = { id: true, code: true, publicSlug: true, name: true, description: true, consultationFeeMinor: true, consultationMinutes: true }
function serviceDto(service: any, firm: any) {
  return { ...service, publicSlug: service.publicSlug ?? '', currencyCode: firm.defaultCurrency }
}

const CATALOG_PAGE_SIZE = 24
const HISTORY_PAGE_SIZE = 20

function encodeCursor(value: Record<string, string>) {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}
/** Opaque keyset continuation; a malformed or foreign cursor is rejected, never widened. */
function decodeCursor(cursor: string | null | undefined, keys: readonly string[]): Record<string, string> | null {
  if (!cursor) return null
  try {
    const value = JSON.parse(Buffer.from(String(cursor).slice(0, 512), 'base64url').toString('utf8'))
    if (value && typeof value === 'object' && keys.every((key) => typeof value[key] === 'string' && value[key].length <= 256)) return value
  } catch {
    // rejected below
  }
  throw new Error('This page is unavailable. Start again from the first page.')
}

export async function consultationCatalogPage(_root: unknown, args: { cursor?: string | null }, context: Context) {
  return runSerializableTransaction(context.prisma, async (tx: any) => {
    const admitted = await publicFirm(tx, 'booking')
    if (!admitted) return { services: [], nextCursor: null }
    const { firm } = admitted
    // Keyset over (sortOrder, publicSlug, id): the firm's chosen order, stable across pages.
    const after = decodeCursor(args.cursor, ['o', 's', 'i'])
    const order = after ? Number(after.o) : null
    if (after && !Number.isInteger(order)) throw new Error('This page is unavailable. Start again from the first page.')
    const rows = await tx.practiceArea.findMany({
      where: { AND: [
        { firmId: firm.id, status: 'active', isPublic: true, publicSlug: { not: null } },
        after ? { OR: [
          { sortOrder: { gt: order } },
          { sortOrder: order, publicSlug: { gt: after.s } },
          { sortOrder: order, publicSlug: after.s, id: { gt: after.i } },
        ] } : {},
      ] },
      orderBy: [{ sortOrder: 'asc' }, { publicSlug: 'asc' }, { id: 'asc' }], take: CATALOG_PAGE_SIZE + 1, select: { ...serviceSelect, sortOrder: true },
    })
    const page = rows.slice(0, CATALOG_PAGE_SIZE)
    const last = page.at(-1)
    return { services: page.map((service: any) => serviceDto(service, firm)), nextCursor: rows.length > CATALOG_PAGE_SIZE && last ? encodeCursor({ o: String(last.sortOrder), s: last.publicSlug, i: last.id }) : null }
  })
}
/** First catalog page (kept for existing callers). */
export async function consultationCatalog(root: unknown, _args: unknown, context: Context) {
  return (await consultationCatalogPage(root, {}, context)).services
}
/** One published service, resolved exactly by its normalized public slug or ID. */
export async function consultationService(_root: unknown, args: { slug?: string | null; id?: string | null }, context: Context) {
  if (Boolean(args.slug) === Boolean(args.id)) throw new Error('Provide a service slug or ID.')
  return runSerializableTransaction(context.prisma, async (tx: any) => {
    const admitted = await publicFirm(tx, 'booking')
    if (!admitted) return null
    const { firm } = admitted
    const target = args.slug ? { publicSlug: String(args.slug).slice(0, 80) } : { id: String(args.id) }
    const service = await tx.practiceArea.findFirst({ where: { ...target, firmId: firm.id, status: 'active', isPublic: true }, select: serviceSelect })
    return service ? serviceDto(service, firm) : null
  })
}
export async function registerConsultationAccount(_root: unknown, args: { name: string; email: string; password: string }, context: Context) {
  if (context.session?.itemId) throw new Error('Sign out before creating an account.')
  const name = args.name?.trim(), email = args.email?.trim().toLowerCase()
  if (!name || name.length > 120 || !email || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || args.password.length < 12 || args.password.length > 1000) throw new Error('Enter a name, valid email and password of at least 12 characters.')
  if (!await publicFirm(context.prisma, 'accounts')) throw new Error('Account registration is unavailable.')
  try {
    // The scoped operation is explicitly admitted above. Keystone owns password
    // hashing/validation; no role, tenant, bootstrap key or existing contact is claimed.
    const user = await context.sudo().db.User.createOne({ data: { name, email, password: args.password, status: 'active', onboardingStatus: 'completed' } })
    return { id: user.id }
  } catch { throw new Error('Account could not be created. Use another email or sign in.') }
}

// ---------------------------------------------------------------------------
// Availability: one rule set shared by the availability query and the booking
// command, so the customer is only offered times the command will accept.
// ---------------------------------------------------------------------------
const BOOKING_LEAD_MS = 60 * 60_000
const BOOKING_HORIZON_MS = 14 * 86_400_000
const SLOT_STEP_MINUTES = 30
const CANDIDATE_STEP_MS = 15 * 60_000
const MAX_OFFERED_SLOTS = 300
// Consultation hours offered for booking: weekdays 9:00 to 17:00 in the firm time zone.
export const CONSULTATION_HOURS = { open: 9 * 60, close: 17 * 60, weekdays: new Set([1, 2, 3, 4, 5]) }
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function validTimezone(value: unknown, fallback = 'UTC') {
  const zone = typeof value === 'string' && value ? value : fallback
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format()
    return zone
  } catch {
    return 'UTC'
  }
}
// Building a formatter costs far more than using one, and open times check thousands of
// candidate starts per request, so each time zone keeps a single formatter.
const clockFormatters = new Map<string, Intl.DateTimeFormat>()
function clockFormatter(timeZone: string) {
  let formatter = clockFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    if (clockFormatters.size < 64) clockFormatters.set(timeZone, formatter)
  }
  return formatter
}
function localClock(date: Date, timeZone: string) {
  const parts = clockFormatter(timeZone).formatToParts(date)
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? ''
  return { weekday: WEEKDAYS.indexOf(part('weekday')), minute: Number(part('hour')) * 60 + Number(part('minute')), day: `${part('year')}-${part('month')}-${part('day')}` }
}
export function insideConsultationHours(start: Date, end: Date, timeZone: string) {
  if (start.getUTCSeconds() || start.getUTCMilliseconds()) return false
  const from = localClock(start, timeZone), to = localClock(end, timeZone)
  return CONSULTATION_HOURS.weekdays.has(from.weekday) && from.day === to.day && from.minute % SLOT_STEP_MINUTES === 0 &&
    from.minute >= CONSULTATION_HOURS.open && to.minute <= CONSULTATION_HOURS.close && to.minute > from.minute
}
function withinHorizon(start: Date, now: number) {
  return start.getTime() >= now + BOOKING_LEAD_MS && start.getTime() <= now + BOOKING_HORIZON_MS
}
type Host = { userId: string; name: string; email: string; managesFirm: boolean; officeId: string | null; timezone: string; session: any }
async function eligibleHosts(tx: any, firm: any): Promise<Host[]> {
  const hosts: Host[] = []
  let after: string | undefined
  for (let page = 0; page < 32; page++) {
    const memberships = await tx.firmMembership.findMany({
      where: { firmId: firm.id, status: 'active', user: { status: 'active' }, role: { firmId: firm.id, status: 'active', canManageIntake: true }, OR: [{ primaryOfficeId: null }, { primaryOffice: { status: 'active' } }], ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: 'asc' }, take: 100,
      select: { id: true, userId: true, user: { select: { name: true, email: true } }, role: { select: { canManageFirm: true } }, primaryOfficeId: true, primaryOffice: { select: { status: true, timezone: true } } },
    })
    for (const membership of memberships) {
      const session = await loadActiveHumanSession(tx, membership.userId, firm.id)
      if (!session) continue
      hosts.push({ userId: membership.userId, name: membership.user?.name ?? '', email: membership.user?.email ?? '', managesFirm: Boolean(membership.role?.canManageFirm), officeId: membership.primaryOfficeId ?? null, timezone: validTimezone(membership.primaryOffice?.timezone, validTimezone(firm.defaultTimezone)), session })
    }
    if (memberships.length < 100) return hosts
    after = memberships[memberships.length - 1].id
  }
  throw new Error('Consultation capacity could not be fully checked. Contact the firm.')
}
/**
 * Consultation hours are the published weekday office hours (CONSULTATION_HOURS in each
 * host's office time zone). A live firm adopts them by publishing its policy with booking
 * enabled, which the Public site screen states next to the booking switch; publicFirm
 * already requires that publication. Anything else stays closed to new bookings.
 */
function requireConfiguredConsultationCalendar(admitted: AdmittedFirm) {
  if (admitted.policy?.status === 'published' && admitted.policy.publicBookingEnabled) return
  throw new Error('Online consultation scheduling is unavailable. Contact the firm.')
}
function busyWhere(firmId: string, hostId: string, start: Date, end: Date) {
  return { firmId, hostId, status: { in: ['requested', 'scheduled'] }, startsAt: { lt: end }, endsAt: { gt: start } }
}

const personKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ')
type HostProfile = { name: string; email?: string | null; practiceAreas: Array<{ id: string }> }
/**
 * Pure: the people a request for one practice area can be booked with. The practice-area page
 * names its attorneys, so those are the only hosts when the firm has published any. Otherwise
 * another published attorney, and only then other intake staff. Someone who runs the firm's
 * settings and has no published attorney profile is never a host.
 */
export function hostsForService<T extends { name: string; email?: string; managesFirm?: boolean }>(hosts: T[], profiles: HostProfile[], serviceId: string): T[] {
  const rank = new Map<string, number>()
  for (const profile of profiles) {
    const value = profile.practiceAreas.some((area) => area.id === serviceId) ? 0 : 1
    for (const key of [personKey(profile.name), profile.email ? `@${personKey(profile.email)}` : '']) if (key) rank.set(key, Math.min(rank.get(key) ?? 2, value))
  }
  const ranked = hosts.map((host) => ({ host, rank: Math.min(rank.get(personKey(host.name)) ?? 2, host.email ? rank.get(`@${personKey(host.email)}`) ?? 2 : 2) }))
    .filter((entry) => entry.rank < 2 || !entry.host.managesFirm)
  const best = Math.min(...ranked.map((entry) => entry.rank))
  return ranked.filter((entry) => entry.rank === best).map((entry) => entry.host)
}
async function publishedProfiles(tx: any, firmId: string): Promise<HostProfile[]> {
  return tx.attorneyProfile.findMany({ where: { firmId, isPublic: true }, select: { name: true, email: true, practiceAreas: { select: { id: true } } }, take: 200 })
}
/** Busy intervals per host over the booking horizon; refuses rather than under-reporting. */
async function hostBusyIntervals(tx: any, firm: any, hosts: Host[], now: number) {
  const busy = new Map<string, Array<{ start: number; end: number }>>()
  for (const host of hosts) {
    const intervals: Array<{ start: number; end: number }> = []
    let after: string | undefined
    let complete = false
    for (let page = 0; page < 64; page++) {
      const rows = await tx.consultation.findMany({ where: { ...busyWhere(firm.id, host.userId, new Date(now), new Date(now + BOOKING_HORIZON_MS + 86_400_000)), ...(after ? { id: { gt: after } } : {}) }, select: { id: true, startsAt: true, endsAt: true }, orderBy: { id: 'asc' }, take: 256 })
      intervals.push(...rows.map((row: any) => ({ start: row.startsAt.getTime(), end: row.endsAt.getTime() })))
      if (rows.length < 256) { complete = true; break }
      after = rows[rows.length - 1].id
    }
    if (!complete) throw new Error('Consultation capacity could not be fully checked. Contact the firm.')
    busy.set(host.userId, intervals)
  }
  return busy
}
/** Bookable starts for one consultation length, by the same rules the booking command enforces. */
function openSlots(hosts: Host[], busy: Map<string, Array<{ start: number; end: number }>>, minutes: number, now: number, horizonMs: number) {
  const slots: Array<{ startsAt: string; endsAt: string }> = []
  const first = Math.ceil((now + BOOKING_LEAD_MS) / CANDIDATE_STEP_MS) * CANDIDATE_STEP_MS
  for (let at = first; at <= now + horizonMs && slots.length < MAX_OFFERED_SLOTS; at += CANDIDATE_STEP_MS) {
    const start = new Date(at), end = new Date(at + minutes * 60_000)
    // Hosts mostly share one time zone, so the hours rule is answered once per zone per start.
    const inHours = new Map<string, boolean>()
    const withinHours = (timezone: string) => {
      let answer = inHours.get(timezone)
      if (answer === undefined) { answer = insideConsultationHours(start, end, timezone); inHours.set(timezone, answer) }
      return answer
    }
    const open = hosts.some((host) => withinHours(host.timezone) &&
      !(busy.get(host.userId) ?? []).some((interval) => interval.start < end.getTime() && interval.end > start.getTime()))
    if (open) slots.push({ startsAt: start.toISOString(), endsAt: end.toISOString() })
  }
  return slots
}

/** Paid-but-unreturned checkouts are settled with the provider before lapsed holds are released. */
async function settleOpenCheckouts(context: Context) {
  const prisma = prismaWithoutGraphQLErrorConversion(context.prisma) as any
  const firms = await prisma.firm.findMany({ where: { status: 'active' }, select: { id: true }, take: 2 }).catch(() => [])
  const firm = firms.length === 1 ? firms[0] : null
  if (firm) await reconcileOpenConsultationCheckouts(prisma, firm.id).catch((error: unknown) => console.error('Open consultation checkouts could not be settled', error))
}

export async function consultationAvailability(_root: unknown, args: { serviceId: string }, context: Context) {
  await settleOpenCheckouts(context)
  return runSerializableTransaction(context.prisma, async (tx: any) => {
    await account(tx, context)
    const admitted = await publicFirm(tx, 'booking')
    if (!admitted) throw new Error('Consultation booking is unavailable.')
    const { firm } = admitted
    requireConfiguredConsultationCalendar(admitted)
    await releaseUnpaidConsultations(tx, firm.id)
    const service = await tx.practiceArea.findFirst({ where: { id: args.serviceId, firmId: firm.id, status: 'active', isPublic: true } })
    if (!service) throw new Error('Service is unavailable.')
    const timezone = validTimezone(firm.defaultTimezone)
    const now = Date.now()
    const hosts = hostsForService(await eligibleHosts(tx, firm), await publishedProfiles(tx, firm.id), service.id)
    const busy = await hostBusyIntervals(tx, firm, hosts, now)
    return { timezone, slots: openSlots(hosts, busy, service.consultationMinutes, now, BOOKING_HORIZON_MS) }
  })
}

const OPEN_TIMES_HORIZON_MS = 7 * 86_400_000
const OPEN_TIMES_PER_SERVICE = 60
/**
 * Public, read-only open times for the coming week, per published practice area, so a
 * visitor can pick a matter and a time before signing in. Same admission, hours, host
 * and overlap rules as the booking command, which re-checks the time on submit. Nothing
 * is written here: unpaid holds that have lapsed still read as busy until the next
 * booking or signed-in availability read releases them, so a time is never over-offered.
 */
export async function consultationOpenTimes(_root: unknown, args: { serviceId?: string | null }, context: Context) {
  return runSerializableTransaction(context.prisma, async (tx: any) => {
    const admitted = await publicFirm(tx, 'booking')
    if (!admitted) return { timezone: 'UTC', services: [] }
    const { firm } = admitted
    try { requireConfiguredConsultationCalendar(admitted) } catch { return { timezone: validTimezone(firm.defaultTimezone), services: [] } }
    const services = await tx.practiceArea.findMany({
      where: { firmId: firm.id, status: 'active', isPublic: true, publicSlug: { not: null }, ...(args.serviceId ? { id: String(args.serviceId) } : {}) },
      orderBy: [{ sortOrder: 'asc' }, { publicSlug: 'asc' }, { id: 'asc' }], take: CATALOG_PAGE_SIZE, select: { id: true, consultationMinutes: true },
    })
    const timezone = validTimezone(firm.defaultTimezone)
    if (!services.length) return { timezone, services: [] }
    const now = Date.now()
    const hosts = await eligibleHosts(tx, firm)
    const busy = await hostBusyIntervals(tx, firm, hosts, now)
    const profiles = await publishedProfiles(tx, firm.id)
    return {
      timezone,
      // Each practice area offers only the times its own attorneys are free.
      services: services.map((service: any) => ({ serviceId: service.id, slots: openSlots(hostsForService(hosts, profiles, service.id), busy, service.consultationMinutes, now, OPEN_TIMES_HORIZON_MS).slice(0, OPEN_TIMES_PER_SERVICE) })),
    }
  })
}

function currentAcknowledgment({ policy }: AdmittedFirm) {
  const notice = String(policy.firstContactNotice).trim()
  return {
    version: firstContactVersion(Number(policy.firstContactNoticeVersion ?? 0)),
    noticeDigest: sha256Digest(notice),
    acknowledgmentDigest: sha256Digest(FIRST_CONTACT_ACKNOWLEDGMENT),
    privacyNoticeVersion: Number(policy.privacyNoticeVersion ?? 0),
  }
}

export async function bookClientConsultation(
  _root: unknown,
  args: { serviceId: string; startsAt: string; requestKey: string; summary?: string | null; jurisdiction: string; opposingParties: string; keyDeadline?: string | null; acknowledgmentVersion: string },
  context: Context,
) {
  if (!context.session?.itemId) throw new Error('Sign in to book a consultation.')
  if (!/^[a-f0-9-]{36}$/i.test(args.requestKey)) throw new Error('Invalid consultation request.')
  let firstContact: ReturnType<typeof validateFirstContact>
  try {
    firstContact = validateFirstContact(args)
  } catch (error) {
    if (error instanceof FirstContactValidationError) throw new Error(error.message)
    throw error
  }
  const { summary } = firstContact
  const start = new Date(args.startsAt)
  if (!Number.isFinite(start.getTime())) throw new Error('Select an available time.')
  await settleOpenCheckouts(context)
  let created = false
  const booked = await runSerializableTransaction(context.prisma, async (tx: any) => {
    created = false
    const user = await account(tx, context)
    const firm = await servicingFirm(tx)
    if (!firm) throw new Error('Consultation servicing is unavailable.')
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`consultation-request:${firm.id}:${args.requestKey}`}))`
    const fingerprint = sha256Digest({ accountId: user.id, serviceId: args.serviceId, startsAt: start.toISOString(), ...firstContact, acknowledgmentVersion: args.acknowledgmentVersion })
    const prior = await tx.consultation.findUnique({ where: { firmId_requestKey: { firmId: firm.id, requestKey: args.requestKey } } })
    if (prior) {
      if (prior.accountId !== user.id || prior.requestDigest !== fingerprint) throw new Error('Request reference is unavailable for this account or has changed.')
      return (await withPayments(tx, [prior]))[0]
    }
    // Only a NEW effect requires current publication and current notices. An
    // exact owned receipt above retains its original immutable consent snapshot.
    const admitted = await publicFirm(tx, 'booking')
    if (!admitted || admitted.firm.id !== firm.id) throw new Error('Consultation booking is unavailable.')
    requireConfiguredConsultationCalendar(admitted) // exact accepted replay above remains available
    const acknowledgment = currentAcknowledgment(admitted)
    if (args.acknowledgmentVersion !== acknowledgment.version) throw new Error('The first-contact notice has changed. Review it and submit again.')
    const service = await tx.practiceArea.findFirst({ where: { id: args.serviceId, firmId: firm.id, status: 'active', isPublic: true } })
    if (!service) throw new Error('Service is unavailable.')
    const end = new Date(start.getTime() + service.consultationMinutes * 60000)
    if (!withinHorizon(start, Date.now())) throw new Error('Select an available time within the next fourteen days.')
    await releaseUnpaidConsultations(tx, firm.id)
    // One client cannot hold two consultations over the same time.
    const own = await tx.consultation.count({ where: { firmId: firm.id, accountId: user.id, status: { in: ['requested', 'scheduled'] }, startsAt: { lt: end }, endsAt: { gt: start } } })
    if (own) throw new Error('You already have a consultation at this time. Open it from your appointments, or choose another time.')
    const everyHost = await eligibleHosts(tx, firm)
    if (!everyHost.length) throw new Error('No consultation host is available.')
    // The practice-area page names the attorneys who handle it, so the request is booked with one of them.
    const hosts = hostsForService(everyHost, await publishedProfiles(tx, firm.id), service.id)
    if (!hosts.length) throw new Error('No consultation host is available.')
    let receiver: Host | null = null
    const inHours = everyHost.filter((host) => insideConsultationHours(start, end, host.timezone))
    const insideHours = hosts.some((host) => inHours.includes(host))
    // All booking writers take the host locks in membership order, whatever order the hosts are
    // then offered the request in, so two bookings can never wait on each other. Raw Consultation CRUD is omitted.
    for (const host of inHours) {
      await assertCurrentCommandActor(tx, context.withSession(host.session), 'canManageIntake')
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`consultation-host:${firm.id}:${host.userId}`}))`
    }
    // Of the attorneys free at this time, the one with the fewest consultations ahead takes it.
    let lightest = Infinity
    for (const host of hosts) {
      if (!inHours.includes(host)) continue
      if (await tx.consultation.count({ where: busyWhere(firm.id, host.userId, start, end) })) continue
      const ahead = await tx.consultation.count({ where: { firmId: firm.id, hostId: host.userId, status: { in: ['requested', 'scheduled'] }, endsAt: { gt: new Date() } } })
      if (ahead < lightest) { lightest = ahead; receiver = host }
    }
    if (!insideHours) throw new Error('Select an available time.')
    if (!receiver) throw new Error('This time is no longer available. Choose another time.')
    const suffix = randomUUID().slice(0, 8).toUpperCase()
    // A returning client keeps one contact record: a second request reuses the contact of their
    // earlier request, so the conflict search does not flag the client against themself.
    const earlier = await tx.consultation.findFirst({ where: { firmId: firm.id, accountId: user.id, intake: { primaryContact: { status: { notIn: ['archived', 'opposing'] } } } }, orderBy: { createdAt: 'desc' }, select: { intake: { select: { primaryContactId: true } } } })
    const contact = earlier?.intake?.primaryContactId
      ? { id: earlier.intake.primaryContactId as string }
      : await tx.contact.create({ data: { firmId: firm.id, ...splitPersonName(user.name), contactType: 'person', status: 'prospective_client', primaryEmail: user.email, conflictSearchAliases: [] } })
    // The same opposing party named again by the same client is the same person, not a new contact.
    const earlierAdverse = earlier?.intake?.primaryContactId
      ? await tx.intakeParticipant.findMany({ where: { firmId: firm.id, participantRole: 'adverse_party', contact: { status: 'opposing' }, intake: { primaryContactId: contact.id } }, select: { contact: { select: { id: true, firstName: true, lastName: true, organizationName: true } } }, take: 200 })
      : []
    const knownAdverse = new Map<string, string>()
    for (const row of earlierAdverse) {
      const key = normalizeConflictTerm(row.contact.organizationName || [row.contact.firstName, row.contact.lastName].filter(Boolean).join(' '))
      if (key && !knownAdverse.has(key)) knownAdverse.set(key, row.contact.id)
    }
    const intake = await tx.intake.create({ data: { firmId: firm.id, intakeNumber: `INT-${suffix}`, title: `${service.name} consultation`, status: 'new', source: 'website', practiceAreaId: service.id, primaryContactId: contact.id, openedById: receiver.userId, assignedToId: receiver.userId, officeId: receiver.officeId, summary, adversePartySummary: firstContact.opposingParties } })
    await tx.intakeParticipant.create({ data: { firmId: firm.id, intakeId: intake.id, contactId: contact.id, participantRole: 'prospective_client', status: 'active' } })
    const acceptedAt = new Date()
    const snapshot = { version: 2, serviceId: service.id, title: service.name, description: service.description, minutes: service.consultationMinutes, feeMinor: service.consultationFeeMinor, currencyCode: firm.defaultCurrency, relationship: 'none', acknowledgmentVersion: acknowledgment.version }
    await tx.intakeSubmission.create({ data: { firmId: firm.id, intakeId: intake.id, submittedByContactId: contact.id, status: 'submitted', schemaVersion: 'consultation-v2', formSchema: { fields: ['service', 'startsAt', 'jurisdiction', 'opposingParties', 'keyDeadline', 'summary', 'acknowledgment'] }, responses: { service: snapshot, startsAt: start.toISOString(), jurisdiction: firstContact.jurisdiction, opposingParties: firstContact.opposingParties, keyDeadline: firstContact.keyDeadline || null, summary, acknowledgment: { ...acknowledgment, acceptedAt: acceptedAt.toISOString() } }, submittedAt: acceptedAt } })
    const check = await tx.conflictCheck.create({ data: { firmId: firm.id, intakeId: intake.id, checkNumber: `CHK-${suffix}`, status: 'requested', requestedById: receiver.userId, searchScope: 'contacts_and_matters', searchVersion: 'v1' } })
    await tx.conflictSearchTerm.create({ data: { firmId: firm.id, checkId: check.id, term: user.name, normalizedTerm: user.name.toLowerCase(), termType: 'person', sourceContactId: contact.id } })
    // Named opposing parties are handled as on a staff intake: each becomes an opposing
    // contact, an adverse-party participant (a matter party on conversion) and a search term.
    if (hasNamedOpposingParty(firstContact.opposingParties)) {
      let names: string[]
      try { names = parseAdversePartyNames(firstContact.opposingParties, [user.name]) } catch { names = [] }
      for (const name of names.slice(0, 25)) {
        const identity = adversePartyContact(name)
        const knownId = knownAdverse.get(normalizeConflictTerm(name))
        const adverse = knownId ? { id: knownId } : await tx.contact.create({ data: { firmId: firm.id, ...identity, status: 'opposing', primaryEmail: '', primaryPhone: '', conflictSearchAliases: [] } })
        await tx.intakeParticipant.create({ data: { firmId: firm.id, intakeId: intake.id, contactId: adverse.id, participantRole: 'adverse_party', status: 'active' } })
        await tx.conflictSearchTerm.create({ data: { firmId: firm.id, checkId: check.id, term: name, normalizedTerm: normalizeConflictTerm(name), termType: identity.contactType, sourceContactId: adverse.id, includeAliases: true } })
      }
      if (!names.length) {
        await tx.conflictSearchTerm.create({ data: { firmId: firm.id, checkId: check.id, term: firstContact.opposingParties.slice(0, 500), normalizedTerm: normalizeConflictTerm(firstContact.opposingParties).slice(0, 500), termType: 'other', includeAliases: false } })
      }
    }
    const row = await tx.consultation.create({ data: { firmId: firm.id, intakeId: intake.id, accountId: user.id, requestKey: args.requestKey, requestDigest: fingerprint, serviceTitle: service.name, serviceSnapshot: snapshot, feeMinor: service.consultationFeeMinor, currencyCode: firm.defaultCurrency, startsAt: start, endsAt: end, status: 'requested', timezone: receiver.timezone, hostId: receiver.userId, officeId: receiver.officeId, participants: { connect: { id: contact.id } } } })
    await recordAuditEvent(tx, { firmId: firm.id, actorUserId: user.id, actorType: 'customer', eventType: 'consultation.requested', category: 'legal_workflow', intakeId: intake.id, metadata: { consultationId: row.id, requestDigest: fingerprint, acknowledgmentVersion: acknowledgment.version } })
    created = true
    return dto(row)
  })
  // A free request is acknowledged now; a paid one is acknowledged when its fee is received.
  if (created && booked.feeMinor <= 0) await sendConsultationEmail(prismaWithoutGraphQLErrorConversion(context.prisma), booked.id, 'requested')
  return booked
}

export async function customerConsultationPage(_root: unknown, args: { cursor?: string | null }, context: Context) {
  await settleOpenCheckouts(context)
  return runSerializableTransaction(context.prisma, async (tx: any) => {
    const user = await account(tx, context)
    const firm = await servicingFirm(tx)
    if (!firm) throw new Error('Appointment history is temporarily unavailable.')
    await releaseUnpaidConsultations(tx, firm.id)
    const after = decodeCursor(args.cursor, ['a', 'c', 'i'])
    if (after && after.a !== user.id) throw new Error('This page is unavailable. Start again from the first page.')
    const keyset = after ? { OR: [{ createdAt: { lt: new Date(after.c) } }, { createdAt: new Date(after.c), id: { gt: after.i } }] } : {}
    const rows = await tx.consultation.findMany({
      where: { AND: [{ accountId: user.id, firmId: firm.id }, keyset] },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: HISTORY_PAGE_SIZE + 1,
    })
    const page = rows.slice(0, HISTORY_PAGE_SIZE)
    const last = page.at(-1)
    return { appointments: await withPayments(tx, page), nextCursor: rows.length > HISTORY_PAGE_SIZE && last ? encodeCursor({ a: user.id, c: last.createdAt.toISOString(), i: last.id }) : null }
  })
}
/** First history page (kept for existing callers). */
export async function customerConsultations(root: unknown, _args: unknown, context: Context) {
  return (await customerConsultationPage(root, {}, context)).appointments
}
export async function customerConsultation(_root: unknown, args: { id: string }, context: Context) {
  await settleOpenCheckouts(context)
  return runSerializableTransaction(context.prisma, async (tx: any) => {
    const user = await account(tx, context)
    const firm = await servicingFirm(tx)
    if (!firm) throw new Error('Appointment history is temporarily unavailable.')
    await releaseUnpaidConsultations(tx, firm.id)
    const row = await tx.consultation.findFirst({ where: { id: args.id, accountId: user.id, firmId: firm.id }, include: { host: { select: { name: true } } } })
    return row ? (await withPayments(tx, [row]))[0] : null
  })
}
