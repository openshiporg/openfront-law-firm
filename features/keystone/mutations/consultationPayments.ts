import type { Context } from ".keystone/types";
import { randomUUID } from "node:crypto";
import { isHumanIdentitySession } from "../access";
import { prismaWithoutGraphQLErrorConversion, runSerializableTransaction } from "../lib/transactions";
import { createPayment, expireCheckout, getPaymentStatus, refundPayment } from "../utils/paymentProviderAdapter";
import { reconcilePaymentByProviderId } from "./portalPayments";
import { applyPaymentRefund, recordAuditEvent } from "./workflow-helpers";
import { sendConsultationEmail } from "../lib/mail";

/**
 * Paid consultations (Clio Grow / Calendly-style): a practice area with a consultation
 * fee takes card payment through Stripe Checkout right after the request is made. The
 * time is held for fifteen minutes; an unpaid request is released afterwards and its checkout page closed. A
 * client cancellation before the start refunds the fee to the card in full.
 */
export const CONSULTATION_PAYMENT_WINDOW_MS = 15 * 60_000;
export const consultationPaymentKey = (consultationId: string) => `consultation:${consultationId}`;
export const consultationIdFromPaymentKey = (key: string | null | undefined) => /^consultation:([^:]+)$/.exec(key ?? "")?.[1] ?? null;
const OPERATING_PROVIDER = "pp_stripe_operating";

export type ConsultationPaymentState = "none" | "due" | "paid" | "refunded" | "expired";

/** Pure: the client-facing payment state of one consultation. */
export function consultationPaymentState(row: { feeMinor: number; status: string }, payment: { status: string; amountMinor: number; refundedMinor?: number | null } | null): ConsultationPaymentState {
  if (row.feeMinor <= 0) return "none";
  if (payment?.status === "refunded") return "refunded";
  if (payment && ["captured", "settled"].includes(payment.status)) {
    return (payment.refundedMinor ?? 0) >= payment.amountMinor ? "refunded" : "paid";
  }
  return row.status === "requested" ? "due" : "expired";
}

/** Pure: an unpaid paid-consultation request older than the checkout window no longer holds its time. */
export function unpaidRequestExpired(row: { feeMinor: number; status: string; createdAt: Date }, paid: boolean, now = Date.now()) {
  return row.feeMinor > 0 && row.status === "requested" && !paid && now - row.createdAt.getTime() > CONSULTATION_PAYMENT_WINDOW_MS;
}

/** Releases held times whose fee was never paid. Runs inside the booking/availability transaction. */
/** A request that lapsed (fee never paid, or its time passed unconfirmed) is no longer an inquiry:
 * when it was the intake's only open consultation and staff have not started on the intake, the
 * intake closes as withdrawn and its open conflict checks are cancelled, so neither sits in a staff queue. */
async function closeIntakeAfterLapsedRequest(tx: any, input: { firmId: string; intakeId: string | null; consultationId: string; cause: string; note: string }) {
  if (!input.intakeId) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`intake:${input.firmId}:${input.intakeId}`}))`;
  const otherOpen = await tx.consultation.count({ where: { firmId: input.firmId, intakeId: input.intakeId, id: { not: input.consultationId }, status: { in: ["requested", "scheduled"] } } });
  if (otherOpen) return;
  const intake = await tx.intake.findFirst({ where: { id: input.intakeId, firmId: input.firmId }, select: { id: true, status: true } });
  if (!intake || intake.status !== "new") return;
  const now = new Date();
  await tx.intake.update({ where: { id: intake.id }, data: { status: "withdrawn", declineReason: input.note, decidedAt: now } });
  await tx.conflictCheck.updateMany({
    where: { firmId: input.firmId, intakeId: intake.id, status: { in: ["requested", "running", "review_required"] } },
    data: { status: "cancelled", completedAt: now, summary: `Cancelled: ${input.note}` },
  });
  await recordAuditEvent(tx, { firmId: input.firmId, eventType: "intake.withdrawn", category: "legal_workflow", intakeId: intake.id, metadata: { fromStatus: "new", toStatus: "withdrawn", cause: input.cause, consultationId: input.consultationId } });
}

export async function releaseUnpaidConsultations(tx: any, firmId: string) {
  const cutoff = new Date(Date.now() - CONSULTATION_PAYMENT_WINDOW_MS);
  const stale = await tx.consultation.findMany({ where: { firmId, status: "requested", feeMinor: { gt: 0 }, createdAt: { lt: cutoff } }, select: { id: true, intakeId: true, feeMinor: true, status: true, createdAt: true } });
  // One read of the fees already paid, so paid requests awaiting confirmation never crowd out lapsed holds.
  const paidKeys = new Set((await tx.payment.findMany({ where: { firmId, idempotencyKey: { in: stale.map((row: any) => consultationPaymentKey(row.id)) }, status: { in: ["captured", "settled", "refunded"] } }, select: { idempotencyKey: true } })).map((p: any) => p.idempotencyKey));
  for (const row of stale) {
    if (paidKeys.has(consultationPaymentKey(row.id))) continue;
    const payment = await tx.payment.findFirst({ where: { firmId, idempotencyKey: consultationPaymentKey(row.id) }, select: { status: true } });
    if (!unpaidRequestExpired(row, Boolean(payment && ["captured", "settled", "refunded"].includes(payment.status)))) continue;
    await tx.consultation.update({ where: { id: row.id }, data: { status: "cancelled", cancellationReason: "Consultation fee was not paid; the time was released." } });
    if (payment) await tx.payment.updateMany({ where: { firmId, idempotencyKey: consultationPaymentKey(row.id), status: "pending" }, data: { status: "cancelled", failedAt: new Date(), failureReason: "Checkout window ended" } });
    await recordAuditEvent(tx, { firmId, eventType: "consultation.payment_expired", category: "financial", intakeId: row.intakeId, metadata: { consultationId: row.id } });
    await closeIntakeAfterLapsedRequest(tx, { firmId, intakeId: row.intakeId, consultationId: row.id, cause: "consultation_fee_not_paid", note: "The consultation fee was not paid and the held time was released." });
  }
  // A free request the firm never confirmed stops being a request once its time has passed.
  const missed = await tx.consultation.findMany({ where: { firmId, status: "requested", feeMinor: { lte: 0 }, startsAt: { lt: new Date() } }, select: { id: true, intakeId: true }, take: 50 });
  for (const row of missed) {
    await tx.consultation.update({ where: { id: row.id }, data: { status: "cancelled", cancellationReason: "The requested time passed before the firm confirmed it." } });
    await recordAuditEvent(tx, { firmId, eventType: "consultation.request_lapsed", category: "legal_workflow", intakeId: row.intakeId, metadata: { consultationId: row.id } });
    await closeIntakeAfterLapsedRequest(tx, { firmId, intakeId: row.intakeId, consultationId: row.id, cause: "consultation_request_lapsed", note: "The requested time passed before the firm confirmed it." });
  }
}

/**
 * A client who pays and then closes the tab never returns to the appointment page. Before any
 * unpaid hold is released, ask the provider about each open checkout so a charged card is
 * recorded as paid instead of the booking being cancelled. Runs outside the booking transaction.
 */
export async function reconcileOpenConsultationCheckouts(prisma: any, firmId: string) {
  const open = await prisma.payment.findMany({
    where: { firmId, status: "pending", idempotencyKey: { startsWith: "consultation:" }, providerPaymentId: { not: "" } },
    orderBy: { createdAt: "asc" }, take: 25, select: { id: true, firmId: true, providerPaymentId: true, idempotencyKey: true, paymentProvider: true },
  });
  for (const payment of open) {
    if (!payment.providerPaymentId) continue;
    try {
      const result = await reconcilePaymentByProviderId(prisma, payment.id, payment.firmId);
      if (result.status === "captured" && !(result as any).replayed) await afterConsultationPaymentCaptured(prisma, payment.id);
      if (["captured", "settled", "refunded"].includes(result.status)) continue;
      // Not paid and the hold has run out: close the checkout page so the card cannot be charged for a released time.
      const consultationId = consultationIdFromPaymentKey(payment.idempotencyKey);
      const held = consultationId ? await prisma.consultation.findFirst({ where: { id: consultationId, firmId }, select: { createdAt: true, status: true } }) : null;
      if (held && payment.paymentProvider && (held.status !== "requested" || Date.now() - held.createdAt.getTime() > CONSULTATION_PAYMENT_WINDOW_MS)) {
        const closed = await expireCheckout({ provider: payment.paymentProvider, paymentId: payment.providerPaymentId });
        // A closed page can no longer be paid, so the payment stops being checked.
        if (closed?.status === "expired") await prisma.payment.updateMany({ where: { id: payment.id, status: "pending" }, data: { status: "cancelled", failedAt: new Date(), failureReason: "Checkout closed after the hold ended" } });
      }
    } catch (error) {
      console.error("Consultation checkout could not be checked with the provider", error);
    }
  }
}

function webBase() {
  return new URL(process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "http://localhost:3000").origin;
}

async function ownedConsultation(prisma: any, context: Context, consultationId: string) {
  const session = context.session as any;
  if (!isHumanIdentitySession(session) || session.listKey !== "User") throw new Error("Sign in to manage your consultation.");
  const row = await prisma.consultation.findFirst({ where: { id: String(consultationId), accountId: session.itemId }, include: { participants: { select: { id: true, primaryEmail: true }, take: 1 }, account: { select: { email: true } } } });
  if (!row) throw new Error("This consultation is unavailable.");
  return row;
}

export async function consultationPaymentFor(prisma: any, consultation: { id: string; firmId: string }) {
  return prisma.payment.findFirst({ where: { firmId: consultation.firmId, idempotencyKey: consultationPaymentKey(consultation.id) } });
}

/** Customer: open (or reopen) Stripe Checkout for an unpaid consultation fee. */
export async function startConsultationPayment(_root: unknown, args: { consultationId: string }, context: Context) {
  const prisma = prismaWithoutGraphQLErrorConversion(context.prisma) as any;
  const consultation = await ownedConsultation(prisma, context, args.consultationId);
  if (consultation.feeMinor <= 0) throw new Error("This consultation has no fee.");
  if (consultation.status !== "requested") throw new Error("This consultation can no longer be paid online.");
  if (Date.now() - consultation.createdAt.getTime() > CONSULTATION_PAYMENT_WINDOW_MS - 60_000) throw new Error("The time held for payment has ended. Request a new time.");
  const payer = consultation.participants[0];
  if (!payer) throw new Error("This consultation is unavailable.");
  const provider = await prisma.paymentProvider.findFirst({ where: { firmId: consultation.firmId, code: OPERATING_PROVIDER, isInstalled: true } });
  if (!provider) throw new Error("Online payment is not configured for this firm.");
  const key = consultationPaymentKey(consultation.id);
  let payment = await prisma.payment.findFirst({ where: { firmId: consultation.firmId, idempotencyKey: key } });
  if (payment && ["captured", "settled", "refunded"].includes(payment.status)) return { url: null, paymentId: payment.id, status: consultationPaymentState(consultation, payment) };
  if (!payment) {
    payment = await prisma.payment.create({ data: {
      firmId: consultation.firmId, payerId: payer.id, paymentNumber: `PAY-${randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase()}`,
      idempotencyKey: key, paymentType: "operating", status: "pending", amountMinor: consultation.feeMinor, refundedMinor: 0,
      currencyCode: consultation.currencyCode, providerCode: provider.code, paymentProviderId: provider.id,
    } });
  }
  // Pay again while the last Checkout page is still open returns that page, so one booking never has two payable pages.
  if (payment.providerPaymentId) {
    const prior = await getPaymentStatus({ provider, paymentId: payment.providerPaymentId });
    if (prior?.status === "succeeded") {
      await reconcilePaymentByProviderId(prisma, payment.id, payment.firmId, payment.payerId);
      return { url: null, paymentId: payment.id, status: consultationPaymentState(consultation, await consultationPaymentFor(prisma, consultation)) };
    }
    if (prior?.status === "open" && prior.data?.url) return { url: prior.data.url as string, paymentId: payment.id, status: "due" };
  }
  // A reopened checkout (the last page expired) gets a fresh Stripe idempotency key per attempt.
  const attempt = `${key}:${randomUUID()}`;
  const page = `${webBase()}/account/appointments/${encodeURIComponent(consultation.id)}`;
  const result = await createPayment({
    provider, amount: payment.amountMinor, currency: payment.currencyCode, paymentId: payment.id, firmId: consultation.firmId, idempotencyKey: attempt,
    successUrl: `${page}?paid=1`, cancelUrl: page,
    consultation: { id: consultation.id, number: consultation.id, title: `${consultation.serviceTitle} consultation fee`, email: consultation.account?.email || payer.primaryEmail || undefined },
  });
  if (!result?.checkoutUrl) throw new Error("Payment provider did not return a checkout URL.");
  await prisma.payment.update({ where: { id: payment.id }, data: { providerPaymentId: result.checkoutSessionId, status: "pending" } });
  return { url: result.checkoutUrl, paymentId: payment.id, status: "due" };
}

/** Retries the refund of a cancelled consultation's fee (idempotent). A provider error is logged, not shown. */
export async function retryCancelledConsultationRefund(prisma: any, firmId: string, consultationId: string) {
  await refundConsultationFee(prisma, { firmId, consultationId, actorUserId: null, explanation: "Consultation was cancelled; refund retried." })
    .catch((error: unknown) => console.error("Consultation refund retry failed", error));
}

/** After a captured consultation payment: a consultation already cancelled is refunded at once. */
export async function afterConsultationPaymentCaptured(prisma: any, paymentId: string, replayed = false) {
  const payment = await prisma.payment.findFirst({ where: { id: paymentId } });
  const consultationId = consultationIdFromPaymentKey(payment?.idempotencyKey);
  if (!payment || !consultationId) return;
  const consultation = await prisma.consultation.findFirst({ where: { id: consultationId, firmId: payment.firmId } });
  if (!consultation) return;
  if (replayed) {
    if (consultation.status === "cancelled") await retryCancelledConsultationRefund(prisma, payment.firmId, consultationId);
    return;
  }
  if (consultation.status !== "cancelled") await sendConsultationEmail(prisma, consultationId, "paid");
  await recordAuditEvent(prisma, { firmId: payment.firmId, eventType: "consultation.fee_paid", category: "financial", intakeId: consultation.intakeId, paymentId: payment.id, metadata: { consultationId, amountMinor: payment.amountMinor } }).catch(() => undefined);
  if (consultation.status === "cancelled") await refundConsultationFee(prisma, { firmId: payment.firmId, consultationId, actorUserId: consultation.accountId, explanation: "Consultation was released before its payment completed." });
}

/** Customer: confirm the fee after returning from Checkout (the webhook does the same server-side). */
export async function reconcileConsultationPayment(_root: unknown, args: { consultationId: string }, context: Context) {
  const prisma = prismaWithoutGraphQLErrorConversion(context.prisma) as any;
  const consultation = await ownedConsultation(prisma, context, args.consultationId);
  const payment = await consultationPaymentFor(prisma, consultation);
  if (!payment?.providerPaymentId) return { status: consultationPaymentState(consultation, payment) };
  if (!["captured", "settled", "refunded"].includes(payment.status)) {
    const result = await reconcilePaymentByProviderId(prisma, payment.id, payment.firmId, payment.payerId);
    if (result.status === "captured" && !(result as any).replayed) await afterConsultationPaymentCaptured(prisma, payment.id);
  } else if (consultation.status === "cancelled" && (payment.refundedMinor ?? 0) < payment.amountMinor) {
    // A cancelled, paid consultation whose refund did not go through when it was cancelled is retried here.
    await retryCancelledConsultationRefund(prisma, payment.firmId, consultation.id);
  }
  return { status: consultationPaymentState(consultation, await consultationPaymentFor(prisma, consultation)) };
}

/** Refunds a captured consultation fee to the card in full and records the refund. Idempotent. */
export async function refundConsultationFee(prisma: any, input: { firmId: string; consultationId: string; actorUserId: string | null; explanation: string }) {
  const key = `${consultationPaymentKey(input.consultationId)}:refund`;
  const prior = await prisma.refund.findFirst({ where: { firmId: input.firmId, idempotencyKey: key } });
  if (prior) return prior;
  const payment = await prisma.payment.findFirst({ where: { firmId: input.firmId, idempotencyKey: consultationPaymentKey(input.consultationId) }, include: { paymentProvider: true } });
  if (!payment || !["captured", "settled"].includes(payment.status) || !payment.paymentProvider || !payment.providerPaymentId) return null;
  const amountMinor = payment.amountMinor - (payment.refundedMinor ?? 0);
  if (amountMinor <= 0) return null;
  const requester = input.actorUserId ?? (await prisma.consultation.findFirst({ where: { id: input.consultationId }, select: { hostId: true, accountId: true } }))?.accountId;
  if (!requester) return null;
  const status = await getPaymentStatus({ provider: payment.paymentProvider, paymentId: payment.providerPaymentId });
  if (!status?.paymentIntentId) throw new Error("The card payment has no settled charge to refund.");
  const providerRefund = await refundPayment({ provider: payment.paymentProvider, paymentId: status.paymentIntentId, amount: amountMinor, idempotencyKey: `law-consultation-refund:${input.firmId}:${input.consultationId}` });
  const providerRefundId = String(providerRefund?.data?.id ?? "");
  if (!["succeeded", "pending"].includes(providerRefund?.status) || !providerRefundId) throw new Error("The card refund was not accepted; check the provider.");
  return runSerializableTransaction(prisma, async (tx: any) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`refund-payment:${input.firmId}:${payment.id}`}))`;
    const again = await tx.refund.findFirst({ where: { firmId: input.firmId, idempotencyKey: key } });
    if (again) return again;
    const now = new Date();
    const refund = await tx.refund.create({ data: {
      firmId: input.firmId, paymentId: payment.id, refundNumber: `REF-${randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase()}`,
      idempotencyKey: key, status: "succeeded", reason: "client_request", amountMinor, currencyCode: payment.currencyCode,
      explanation: input.explanation.slice(0, 4000), requestedById: requester, requestedAt: now, processedAt: now, providerRefundId,
    } });
    await applyPaymentRefund(tx, payment.id, amountMinor);
    await recordAuditEvent(tx, { firmId: input.firmId, eventType: "refund.succeeded", category: "financial", actorUserId: input.actorUserId, paymentId: payment.id, metadata: { refundId: refund.id, providerRefundId, amountMinor, source: "consultation_cancelled", consultationId: input.consultationId } });
    return refund;
  });
}

/**
 * Runs on its own every minute in the server process, with no visitor needed: records card
 * payments whose client never came back from Checkout (same path as the return page, so a
 * payment is recorded once), then releases holds that ran out and closes their pages.
 */
export async function sweepConsultationPayments(prisma: any) {
  const firms = await prisma.firm.findMany({ where: { status: "active" }, select: { id: true }, take: 50 });
  for (const firm of firms) {
    await reconcileOpenConsultationCheckouts(prisma, firm.id);
    await runSerializableTransaction(prisma, (tx: any) => releaseUnpaidConsultations(tx, firm.id));
  }
}
