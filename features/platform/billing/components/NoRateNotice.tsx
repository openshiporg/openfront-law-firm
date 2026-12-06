import Link from 'next/link'

import { keystoneClient } from '@/features/dashboard/lib/keystoneClient'
import { Notice } from '@/features/platform/components/ui'

// A fresh install has no rate card, so billable time saves without an amount and the firm
// only learns at invoice time. Say so where time is recorded and billed, until a card is active.
export async function NoRateNotice() {
  const response = await keystoneClient<{ rateCardsCount: number }>(`
    query ActiveRateCards { rateCardsCount(where: { status: { equals: active } }) }
  `)
  if (!response.success || response.data.rateCardsCount > 0) return null
  return (
    <Notice className="text-sm">
      No billing rate is set yet, so billable time has no amount and cannot be invoiced.{' '}
      <Link href="/dashboard/platform/billing#rates" className="font-medium text-foreground underline underline-offset-4">Set your hourly rates in Billing</Link>
    </Notice>
  )
}
