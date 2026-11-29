export const MATTER_PARTY_ROLES = [
  ['client', 'Client'], ['opposing_party', 'Opposing party'], ['claimant', 'Claimant'], ['respondent', 'Respondent'],
  ['witness', 'Witness'], ['expert', 'Expert'], ['counsel', 'Counsel'], ['adjudicator', 'Adjudicator'], ['other', 'Other'],
] as const

export const MATTER_PARTY_SIDES = [['our_client', 'Our client'], ['adverse', 'Adverse'], ['neutral', 'Neutral'], ['unknown', 'Unknown']] as const

export const INTAKE_PARTY_ROLES = [
  ['prospective_client', 'Prospective client'], ['adverse_party', 'Adverse party'], ['related_party', 'Related party'],
  ['witness', 'Witness'], ['referrer', 'Referrer'], ['other', 'Other'],
] as const

export type MatterPartyEntry = {
  id: string
  partyRole: string
  side: string
  isPrimaryClient: boolean
  notes: string | null
  contact: { id: string; displayName: string | null } | null
}

export type IntakePartyEntry = { id: string; participantRole: string; notes: string | null; contact: { id: string; displayName: string | null } | null }

export type IntakeWithParties = {
  id: string
  intakeNumber: string
  title: string
  status: string
  primaryContact: { displayName: string | null } | null
  participants: IntakePartyEntry[]
}
