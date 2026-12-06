const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

// QA r8: the sharing-rules form offered choices that saved a rule the portal never enforced.
// Compile the pure rule out of the library and check what the form and the server accept.
const lib = fs.readFileSync(path.join(__dirname, '../features/keystone/lib/portal-policy.ts'), 'utf8')
const start = lib.indexOf('export const PORTAL_POLICY_STATUSES')
const end = lib.indexOf('// Session identifies the human/firm')
const js = ts.transpileModule(lib.slice(start, end), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const mod = { exports: {} }
new Function('exports', 'module', js)(mod.exports, mod)
const { normalizePortalPolicy, PORTAL_POLICY_STATUSES } = mod.exports

test('the team-only rule over open, on hold and closing matters is enforced', () => {
  assert.equal(normalizePortalPolicy('read_intersection', ['open', 'closing']).admission, 'admitted')
})

test('other modes or statuses would never take effect', () => {
  assert.equal(normalizePortalPolicy('manager_discovery_review', ['open']).admission, 'review_required')
  assert.equal(normalizePortalPolicy('read_intersection', ['open', 'closed']).admission, 'review_required')
})

test('the form offers only enforced choices and no preview wording', () => {
  const form = fs.readFileSync(path.join(__dirname, '../features/platform/portal/components/PortalPolicyForms.tsx'), 'utf8')
  assert.doesNotMatch(form, /preview|not enforced/i)
  assert.match(form, /name="mode" value="read_intersection"/)
  const offered = [...form.matchAll(/\['([a-z_]+)', '[^']+'\]/g)].map((m) => m[1])
  assert.deepEqual(offered.sort(), [...PORTAL_POLICY_STATUSES].sort())
})

test('the server refuses to save a rule that would not be enforced', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../features/keystone/mutations/portalPolicyWorkflows.ts'), 'utf8')
  assert.match(workflow, /if \(policy\.admission !== "admitted"\) \{\s*throw new Error/)
})
