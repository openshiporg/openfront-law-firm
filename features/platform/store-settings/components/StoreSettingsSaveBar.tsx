'use client'

import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/**
 * Store Settings save control, in the page where the form ends, at every width.
 * It is never pinned over the form: a pinned bar covered the field behind it on a phone.
 * Pass `button` to use the repo's own raised-pill save button (e.g. a form submit Pill).
 */
export function StoreSettingsSaveBar({
  onSave,
  isSaving,
  status,
  label = 'Save Settings',
  button,
  className,
}: {
  onSave?: () => void
  isSaving: boolean
  status?: string | null
  label?: string
  button?: ReactNode
  className?: string
}) {
  const control = button ?? (
    <Button onClick={onSave} disabled={isSaving} className="h-10 rounded-full px-5 text-sm" type="button">
      {isSaving ? 'Saving...' : label}
    </Button>
  )

  return (
    <div className={cn('flex items-center gap-3', className)}>
      {status ? <span className="text-xs text-muted-foreground">{status}</span> : null}
      {control}
    </div>
  )
}
