import { PracticePage } from '@/features/platform/components/PracticePageFrame'
import { EmptyState, ErrorBanner, Panel, StatusDot, pillPrimaryClass } from '@/features/platform/components/ui'
import { isPaymentProviderConfigured } from '@/features/keystone/utils/paymentProviderConfig'
import { addStripeProviders, listPaymentProviders } from '../actions/paymentProviders'
import { ProviderSwitch } from '../components/ProviderSwitch'

export async function PaymentProvidersPage() {
  const result = await listPaymentProviders()
  const providers = result.success ? result.data.paymentProviders : []
  return (
    <PracticePage
      title="Payment providers"
      description="Accounts that take client payments online."
      trail={[{ label: 'Payment providers' }]}
      meta="Operating payments settle consultation fees and invoices. Trust deposits use a separate account, with card fees billed to operating (ABA Model Rule 1.15)."
    >
      <div className="min-w-0 space-y-6">
        {!result.success ? <ErrorBanner title="Payment providers unavailable">{result.error}</ErrorBanner> : null}
        <Panel title="Accounts" bodyClassName="p-0">
          {providers.length ? (
            <ul className="divide-y divide-border">
              {providers.map((provider) => {
                const configured = isPaymentProviderConfigured(provider.code, provider.credentials ?? undefined)
                return (
                  <li key={provider.id} className="flex min-w-0 flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <p className="flex min-w-0 items-center gap-2 text-sm font-semibold">
                        <StatusDot tone={provider.isInstalled ? (configured ? 'emerald' : 'amber') : 'zinc'} />
                        <span className="min-w-0 break-words">{provider.name}</span>
                      </p>
                      <p className="mt-0.5 pl-4 text-xs text-muted-foreground">
                        {provider.account === 'trust' ? 'Trust / IOLTA account' : 'Operating account'} · {provider.isInstalled ? 'On' : 'Off'} · {configured ? 'Keys set up' : 'Keys not set up'}
                      </p>
                    </div>
                    <ProviderSwitch id={provider.id} name={provider.name} isInstalled={provider.isInstalled} account={provider.account} />
                  </li>
                )
              })}
            </ul>
          ) : <div className="p-4"><EmptyState title="No payment providers yet" /></div>}
        </Panel>
        {providers.length < 2 ? (
          <form action={addStripeProviders}>
            <button type="submit" className={`${pillPrimaryClass} min-h-11`}>Add Stripe operating and trust accounts</button>
          </form>
        ) : null}
      </div>
    </PracticePage>
  )
}
