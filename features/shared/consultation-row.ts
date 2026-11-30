/** How a consultation reads in the staff calendar. Shared by the workspace read and its later pages, so page 2 reads like page 1. */
export type ConsultationRowRecord = {
  status?: string | null
  startsAt?: string | Date | null
  location?: string | null
  feeState?: string | null
  intake?: { intakeNumber?: string | null; title?: string | null; primaryContact?: { displayName?: string | null } | null } | null
  host?: { name?: string | null } | null
}

export function consultationRowText(record: ConsultationRowRecord, now = new Date()) {
  const passed = record.status === 'requested' && record.startsAt && new Date(record.startsAt) < now
  const fee = record.feeState === 'paid'
    ? (record.status === 'requested' ? ' · paid, awaiting confirmation' : ' · fee paid')
    : record.feeState === 'due' ? ' · awaiting payment' : record.feeState === 'refunded' ? ' · fee refunded' : ''
  return {
    title: `${passed ? 'Time passed, never confirmed · ' : ''}${record.intake?.title ?? 'Prospective-client consultation'}`,
    subtitle: `${record.intake?.primaryContact?.displayName ?? 'Client unavailable'} · ${record.intake?.intakeNumber ?? 'Intake'} · with ${record.host?.name ?? 'unassigned host'}${record.location ? ` · ${record.location}` : ''}${fee}`,
  }
}
