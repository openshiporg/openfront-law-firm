'use client'

import { useActionState, useState } from 'react'

import { pillClass, pillDangerClass, pillPrimaryClass } from '@/features/platform/components/ui'
import { togglePaymentProvider, type ProviderToggleState } from '../actions/paymentProviders'

const initial: ProviderToggleState = { ok: false, message: '', revision: 0 }

/** Turning a provider off stops clients paying online, so it asks first; turning one on does not. */
export function ProviderSwitch({ id, name, isInstalled, account }: { id: string; name: string; isInstalled: boolean; account: 'operating' | 'trust' }) {
  const [state, action, pending] = useActionState(togglePaymentProvider, initial)
  const [confirming, setConfirming] = useState(false)
  const consequence = account === 'trust'
    ? 'Clients will not be able to pay trust deposits online until it is turned on again.'
    : 'Clients will not be able to pay consultation fees or invoices online until it is turned on again.'
  return (
    <div className="grid min-w-0 justify-items-start gap-2 sm:justify-items-end">
      {isInstalled && confirming ? (
        <form action={action} onSubmit={() => setConfirming(false)} className="grid min-w-0 gap-2 rounded-[6px] border border-destructive/40 p-3 sm:max-w-sm">
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="isInstalled" value="false" />
          <p className="text-sm text-foreground">Turn off {name}? {consequence}</p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={pending} className={`${pillDangerClass} min-h-11`}>{pending ? 'Turning off…' : 'Turn off payments'}</button>
            <button type="button" onClick={() => setConfirming(false)} className={`${pillClass} min-h-11`}>Keep it on</button>
          </div>
        </form>
      ) : isInstalled ? (
        <button type="button" onClick={() => setConfirming(true)} className={`${pillClass} min-h-11`}>Turn off…</button>
      ) : (
        <form action={action}>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="isInstalled" value="true" />
          <button type="submit" disabled={pending} className={`${pillPrimaryClass} min-h-11`}>{pending ? 'Turning on…' : 'Turn on'}</button>
        </form>
      )}
      {state.message ? <p role={state.ok ? 'status' : 'alert'} className={state.ok ? 'text-sm text-foreground' : 'text-sm text-destructive'}>{state.message}</p> : null}
    </div>
  )
}
