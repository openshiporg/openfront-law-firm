'use server'

import { revalidatePath } from 'next/cache'

import { keystoneClient } from '@/features/dashboard/lib/keystoneClient'
import { commandResult, formChoice, formText, type CommandState } from '@/features/platform/components/commandState'

import { INTAKE_PARTY_ROLES, MATTER_PARTY_ROLES, MATTER_PARTY_SIDES, type IntakeWithParties, type MatterPartyEntry } from './partyOptions'

const matterRoles = MATTER_PARTY_ROLES.map(([value]) => value)
const matterSides = MATTER_PARTY_SIDES.map(([value]) => value)
const intakeRoles = INTAKE_PARTY_ROLES.map(([value]) => value)
const reviewNote = (conflictCheckId: string | null | undefined) => conflictCheckId ? ' A conflict check was opened for the change; review it under Intake & conflicts.' : ''

type PartyChange = { id: string; status: string; conflictCheckId: string | null }

/** Active parties on one matter, read as the signed-in viewer. Null when the role cannot read them. */
export async function getMatterParties(matterId: string): Promise<MatterPartyEntry[] | null> {
  const response = await keystoneClient<{ matterParties: MatterPartyEntry[] | null }>(`
    query MatterPartyMaintenance($id: ID!) {
      matterParties(where: { matter: { id: { equals: $id } }, status: { equals: active } }, orderBy: [{ createdAt: asc }, { id: asc }], take: 100) {
        id partyRole side isPrimaryClient notes contact { id displayName }
      }
    }
  `, { id: matterId })
  return response.success && Array.isArray(response.data.matterParties) ? response.data.matterParties : null
}

/** Open intakes with their active parties, newest first. */
export async function getOpenIntakeParties(): Promise<IntakeWithParties[] | null> {
  const response = await keystoneClient<{ intakes: IntakeWithParties[] | null }>(`
    query IntakePartyMaintenance {
      intakes(where: { status: { notIn: [converted, declined, withdrawn] } }, orderBy: [{ updatedAt: desc }, { id: asc }], take: 50) {
        id intakeNumber title status primaryContact { displayName }
        participants(where: { status: { equals: active } }, orderBy: [{ createdAt: asc }, { id: asc }], take: 50) { id participantRole notes contact { id displayName } }
      }
    }
  `)
  return response.success && Array.isArray(response.data.intakes) ? response.data.intakes : null
}

/** Corrects a matter party's role, side or notes, or removes the party. */
export async function saveMatterParty(previous: CommandState, formData: FormData): Promise<CommandState> {
  try {
    const matterId = formText(formData, 'matterId', { label: 'Matter', min: 1, max: 200 })
    const partyId = formText(formData, 'partyId', { label: 'Party', min: 1, max: 200 })
    const remove = formData.get('intent') === 'remove'
    const reason = formText(formData, 'reason', { label: 'Reason', min: 5, max: 2000 })
    const variables = remove
      ? { partyId, remove: true, reason, partyRole: null, side: null, notes: null }
      : {
          partyId, remove: false, reason,
          partyRole: formChoice(formData, 'partyRole', matterRoles, 'role'),
          side: formChoice(formData, 'side', matterSides, 'side'),
          notes: formText(formData, 'notes', { label: 'Notes', max: 2000 }),
        }
    const response = await keystoneClient<{ changeMatterParty: PartyChange }>(`
      mutation ChangeMatterParty($partyId: ID!, $partyRole: String, $side: String, $notes: String, $remove: Boolean, $reason: String!) {
        changeMatterParty(partyId: $partyId, partyRole: $partyRole, side: $side, notes: $notes, remove: $remove, reason: $reason) { id status conflictCheckId }
      }
    `, variables)
    if (!response.success) throw new Error(response.error)
    revalidatePath(`/dashboard/platform/matters/${encodeURIComponent(matterId)}`)
    return commandResult(previous, true, remove ? 'Party removed from the matter.' : `Party saved.${reviewNote(response.data.changeMatterParty.conflictCheckId)}`)
  } catch (error) {
    return commandResult(previous, false, error instanceof Error ? error.message : 'The party change was not saved.')
  }
}

/** Adds a party to an open intake, corrects its role or notes, or removes it. */
export async function saveIntakeParty(previous: CommandState, formData: FormData): Promise<CommandState> {
  try {
    const intent = String(formData.get('intent') ?? 'change')
    let conflictCheckId: string | null = null
    if (intent === 'add') {
      const response = await keystoneClient<{ addIntakeParticipant: PartyChange }>(`
        mutation AddIntakeParticipant($intakeId: ID!, $contactId: ID!, $participantRole: String!, $notes: String) {
          addIntakeParticipant(intakeId: $intakeId, contactId: $contactId, participantRole: $participantRole, notes: $notes) { id status conflictCheckId }
        }
      `, {
        intakeId: formText(formData, 'intakeId', { label: 'Intake', min: 1, max: 200 }),
        contactId: formText(formData, 'contactId', { label: 'Contact', min: 1, max: 200 }),
        participantRole: formChoice(formData, 'participantRole', intakeRoles, 'role'),
        notes: formText(formData, 'notes', { label: 'Notes', max: 2000 }) || null,
      })
      if (!response.success) throw new Error(response.error)
      conflictCheckId = response.data.addIntakeParticipant.conflictCheckId
    } else {
      const remove = intent === 'remove'
      const response = await keystoneClient<{ changeIntakeParticipant: PartyChange }>(`
        mutation ChangeIntakeParticipant($participantId: ID!, $participantRole: String, $notes: String, $remove: Boolean, $reason: String!) {
          changeIntakeParticipant(participantId: $participantId, participantRole: $participantRole, notes: $notes, remove: $remove, reason: $reason) { id status conflictCheckId }
        }
      `, {
        participantId: formText(formData, 'participantId', { label: 'Party', min: 1, max: 200 }),
        participantRole: remove ? null : formChoice(formData, 'participantRole', intakeRoles, 'role'),
        notes: remove ? null : formText(formData, 'notes', { label: 'Notes', max: 2000 }),
        remove,
        reason: formText(formData, 'reason', { label: 'Reason', min: 5, max: 2000 }),
      })
      if (!response.success) throw new Error(response.error)
      conflictCheckId = response.data.changeIntakeParticipant.conflictCheckId
    }
    revalidatePath('/dashboard/platform/intake')
    return commandResult(previous, true, `${intent === 'add' ? 'Party added to the intake.' : intent === 'remove' ? 'Party removed from the intake.' : 'Party saved.'}${reviewNote(conflictCheckId)}`)
  } catch (error) {
    return commandResult(previous, false, error instanceof Error ? error.message : 'The party change was not saved.')
  }
}
