import { ErrorBanner } from '@/features/platform/components/ui'
import { getFirmTimeZone } from '@/features/platform/lib/firmTimeZone'
import { getIntakeSetup } from '../actions/startIntake'
import { getConflictReviewSetup } from '../actions/manageConflictReview'
import { IntakeStartPanel } from './IntakeStartPanel'
import { IntakeConversionPanel } from './IntakeConversionPanel'
import { ConflictReviewPanel } from './ConflictReviewPanel'
import { getOpenIntakeParties } from '@/features/platform/parties/partyActions'
import { IntakePartiesPanel } from '@/features/platform/parties/PartyPanels'
import { getAuthenticatedUser } from '@/features/dashboard/actions/auth'
import { canOpenPlatformPath } from '@/features/dashboard/lib/sidebarAccess'

/** Starts the panel's reads. The page calls this before its own read, so the two run side by side, not one after the other. */
export function loadIntakeOperations(reviewPage = 1, decisionPage = 1) {
  const loading = Promise.all([getIntakeSetup(decisionPage), getConflictReviewSetup(reviewPage), getFirmTimeZone(), getOpenIntakeParties(), getAuthenticatedUser()])
  loading.catch(() => undefined)
  return loading
}

export async function IntakeOperationsPanel({ reviewPage = 1, decisionPage = 1, pageHref, decisionPageHref, loading }: { reviewPage?: number; decisionPage?: number; pageHref?: (page: number) => string; decisionPageHref?: (page: number) => string; loading?: ReturnType<typeof loadIntakeOperations> }) {
  const [response, conflicts, timeZone, intakeParties, session] = await (loading ?? loadIntakeOperations(reviewPage, decisionPage))
  // A candidate is a link only when this role can open the page it points to.
  const sessionUser = session.success ? session.data?.authenticatedItem : null
  const canOpenSources = { contacts: canOpenPlatformPath('/dashboard/platform/contacts', sessionUser), matters: canOpenPlatformPath('/dashboard/platform/matters', sessionUser) }
  const reviewHrefs = conflicts.success && pageHref ? {
    previous: conflicts.data.page > 1 ? pageHref(conflicts.data.page - 1) : null,
    next: conflicts.data.page < conflicts.data.pageCount ? pageHref(conflicts.data.page + 1) : null,
  } : undefined
  const decisionHrefs = response.success && decisionPageHref ? {
    previous: response.data.decisionPage > 1 ? decisionPageHref(response.data.decisionPage - 1) : null,
    next: response.data.decisionPage < response.data.decisionPageCount ? decisionPageHref(response.data.decisionPage + 1) : null,
  } : undefined
  if (!response.success) return <ErrorBanner title="Intake unavailable">{response.error}</ErrorBanner>
  return (
    <div className="min-w-0 space-y-8">
      {/* Clearing conflicts and opening cleared matters is the daily work; a new intake is the less frequent entry. */}
      {conflicts.success ? <ConflictReviewPanel setup={conflicts.data} pageHrefs={reviewHrefs} timeZone={timeZone} canOpenSources={canOpenSources} /> : <ErrorBanner title="Conflict review unavailable">{conflicts.error}</ErrorBanner>}
      <IntakeConversionPanel setup={response.data} pageHrefs={decisionHrefs} />
      <details id="intake-parties" className="scroll-mt-28 overflow-hidden rounded-[6px] border border-border bg-card">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">Parties on open intakes<span className="text-xs font-normal text-muted-foreground">Add, correct or remove</span></summary>
        <IntakePartiesPanel intakes={intakeParties} />
      </details>
      <details id="new-intake" className="group/new scroll-mt-28 rounded-[6px] border border-border bg-card open:border-0 open:bg-transparent">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold group-open:sr-only [&::-webkit-details-marker]:hidden">New intake<span className="text-xs font-normal text-muted-foreground">Open the form</span></summary>
        <IntakeStartPanel setup={response.data} />
      </details>
    </div>
  )
}
