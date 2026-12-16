// Run from repository root: node --test tests/schedule-feedback.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

// Load real form validation, date conversion, public error filtering and command handling.
function load(file, imports = {}) {
  const exports = {}
  const source = fs.readFileSync('features/' + file + '.ts', 'utf8')
  const js = ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 })
  vm.runInNewContext(js, { exports, Error, require(name) {
    assert.ok(Object.hasOwn(imports, name), name)
    return imports[name]
  } })
  return exports
}
const security = load('dashboard/lib/security')
const state = load('platform/components/commandState')
const dates = load('platform/lib/datetime')
const types = load('platform/consultations/lib/scheduleTypes')

async function submit(response, overlapping = 0) {
  let writes = 0, refreshes = 0
  const { scheduleConsultationCommand } = load('platform/consultations/actions/scheduleConsultation', {
    'next/cache': { revalidatePath() { refreshes++ } },
    '@/features/dashboard/lib/security': security,
    '@/features/platform/components/commandState': state,
    '@/features/platform/lib/datetime': dates,
    '@/features/platform/lib/firmTimeZone': { getFirmTimeZone: async () => 'UTC' },
    '../lib/scheduleTypes': types,
    '@/features/dashboard/lib/keystoneClient': { keystoneClient: async query => {
      if (query.includes('query ScheduleCheck')) return { success: true, data: { consultation: { status: 'requested' }, overlapping } }
      if (query.includes('query ScheduleHost')) return { success: true, data: { firmMembershipsCount: 1 } }
      assert.ok(query.includes('mutation ScheduleConsultation'))
      writes++
      return response
    } },
  })
  const form = new FormData()
  for (const [key, value] of Object.entries({ consultationId: 'consultation', hostId: 'host', durationMinutes: '30', date: '2026-12-21', time: '10:00' })) form.set(key, value)
  const result = await scheduleConsultationCommand(state.initialCommandState, form)
  return { ...result, writes, refreshes }
}

test('uncertain result asks for a reload, not a diagnosis or a second submission', async () => {
  const r = await submit({ success: false, error: security.PUBLIC_REQUEST_ERROR })
  assert.equal(r.ok, false)
  assert.equal(r.writes, 1)
  assert.equal(r.refreshes, 0)
  assert.match(r.message, /could not be confirmed.*Reload/)
})
test('a readable refusal survives the command boundary', async () => {
  const message = 'The host already has a consultation at that time.'
  const error = security.publicGraphQLErrorMessage({ response: { errors: [{ message, extensions: { code: 'COMMAND_REFUSED' } }] } })
  const r = await submit({ success: false, error })
  assert.equal(r.message, message)
  assert.equal(r.writes, 1)
})
test('internal diagnostics stay hidden', async () => {
  const error = security.publicGraphQLErrorMessage({ response: { errors: [{ message: 'Prisma invocation failed', extensions: { code: 'COMMAND_REFUSED' } }] } })
  assert.doesNotMatch((await submit({ success: false, error })).message, /Prisma|invocation/)
})
test('existing overlap check still stops before submission', async () => {
  const r = await submit(null, 1)
  assert.equal(r.writes, 0)
  assert.match(r.message, /host already has/)
})
test('successful scheduling still refreshes the same three paths', async () => {
  const r = await submit({ success: true, data: { scheduleConsultation: { status: 'scheduled' } } })
  assert.equal(r.ok, true)
  assert.equal(r.writes, 1)
  assert.equal(r.refreshes, 3)
})
