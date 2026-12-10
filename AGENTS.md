# Openfront Law Firm: guide for agents

Real legal-practice software sold to real firms. Nothing here is a mock, sandbox or demo mode; every main action must work on the live site.

## Where things live
- Models (Keystone lists): `features/keystone/models/` (matters, intake, conflicts, billing, payments, trust, portal, documents, roles). Registry: `models/index.ts`. Schema: `schema.prisma`, `schema.graphql`, migrations in `migrations/`.
- Commands (every state change, with permission checks, matter access and idempotency keys): `features/keystone/mutations/`, registered in `mutations/index.ts`. Add a workflow here, never write state from a page.
- Access rules and matter confidentiality / ethical walls: `features/keystone/access.ts`, `features/keystone/security/`.
- Staff screens: `features/platform/<area>/` (screens, components, server actions) mounted under `app/dashboard/(admin)/platform/`.
- Public site, booking and client account: `features/storefront/`; client portal: `features/portal/`, `app/portal/`.
- Payments: adapters in `features/integrations/payment/` (Stripe); webhook route `app/api/payment-webhooks/[providerId]`. A one-minute sweep (`instrumentation.ts`, `features/keystone/lib/consultation-sweep`) records paid-but-unreturned consultation checkouts.

## Main workflows
- Consultation: `/consultation` -> `bookClientConsultation` -> Stripe checkout -> `reconcileConsultationPayment` -> conflict check (Intake & conflicts) -> staff confirm -> `convertIntakeToMatter` (adds the responsible attorney to the matter team with edit and bill).
- Billing: time entry (submit, approve) -> `assembleDraftInvoice` -> approve -> issue -> `recordManualPayment` / `allocatePayment` -> refunds (`requestRefund`, `refundCardPayment`).
- Trust: Trust & accounting -> open account (needs activation) -> client ledger -> `postTrustTransaction`. Over-disbursing a ledger is refused.

## Rules that surprise people
- Billing and editing authority is per matter: a user needs the role permission AND an active `MatterTeamMember` row with `canBill` / `canEdit`. Only the responsible attorney gets one at conversion; add others under the matter's Team access.
- Conflict checks are cleared only by an attorney or admin; intake staff can start and send to final review.

## Add a feature the way existing ones are built
Model in `models/`, command in `mutations/` (permission, matter access, serializable transaction, idempotency, audit event), register it, then a screen and server action in `features/platform/<area>/` that calls it through `keystoneClient`. Add a node test in `tests/`.

## Run, migrate, test
`npm run dev`; `npm run migrate:gen` (needs DATABASE_URL, use a scratch database) then `npm run migrate`; `npx tsc --noEmit`; `node --test tests/`.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes: APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.

<!-- END:nextjs-agent-rules -->
