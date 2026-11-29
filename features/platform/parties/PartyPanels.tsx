'use client'

import { useState } from 'react'
import { Plus } from 'lucide-react'

import { FormSelect } from '@/components/ui/form-select'
import { FormFooter, ReasonField, TextField, useCommand } from '@/features/platform/components/CommandFormParts'
import { SearchableOptionSelect } from '@/features/platform/components/SearchableOptionSelect'
import { useKeptForm } from '@/features/platform/components/useKeptForm'
import { EmptyState, Panel, Track, fieldClass, labelClass, statusLabel, trackItemClass } from '@/features/platform/components/ui'

import { saveIntakeParty, saveMatterParty } from './partyActions'
import { INTAKE_PARTY_ROLES, MATTER_PARTY_ROLES, MATTER_PARTY_SIDES, type IntakePartyEntry, type IntakeWithParties, type MatterPartyEntry } from './partyOptions'

type Options = ReadonlyArray<readonly [string, string]>
const labelOf = (options: Options, value: string) => options.find(([key]) => key === value)?.[1] ?? statusLabel(value)

function Choice({ id, name, label, defaultValue, options }: { id: string; name: string; label: string; defaultValue: string; options: Options }) {
  return <label htmlFor={id} className={labelClass}>{label}<FormSelect id={id} name={name} defaultValue={defaultValue} className={fieldClass}>{options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</FormSelect></label>
}

function Heading({ title, count }: { title: string; count: number }) {
  return <h2 className="flex min-w-0 items-baseline gap-2 text-sm font-semibold text-foreground"><span className="truncate">{title}</span><span className="lf-figures text-sm font-normal text-muted-foreground">{count.toLocaleString()}</span></h2>
}

function MatterPartyForms({ matterId, party, onDone }: { matterId: string; party: MatterPartyEntry; onDone: () => void }) {
  const [state, action, pending] = useCommand(saveMatterParty, onDone)
  const form = useKeptForm(action, state)
  const [removeState, removeAction, removing] = useCommand(saveMatterParty, onDone)
  const removeForm = useKeptForm(removeAction, removeState)
  if (party.isPrimaryClient) return <p className="text-sm leading-6 text-muted-foreground">This is the matter&apos;s client. The client of a matter is fixed when the matter is opened and cannot be changed or removed here.</p>
  return (
    <>
      <form {...form} className="grid gap-4 sm:grid-cols-2">
        <input type="hidden" name="matterId" value={matterId} />
        <input type="hidden" name="partyId" value={party.id} />
        <Choice id={`party-role-${party.id}`} name="partyRole" label="Role" defaultValue={party.partyRole} options={MATTER_PARTY_ROLES} />
        <Choice id={`party-side-${party.id}`} name="side" label="Side" defaultValue={party.side} options={MATTER_PARTY_SIDES} />
        <TextField id={`party-notes-${party.id}`} name="notes" label="Notes" defaultValue={party.notes ?? ''} maxLength={2000} className="sm:col-span-2" />
        <ReasonField id={`party-reason-${party.id}`} label="Reason for the change" className="sm:col-span-2" />
        <FormFooter state={state} pending={pending} label="Save party" className="sm:col-span-2" />
      </form>
      <form {...removeForm} className="grid gap-3 border-t border-border pt-4">
        <input type="hidden" name="matterId" value={matterId} />
        <input type="hidden" name="partyId" value={party.id} />
        <input type="hidden" name="intent" value="remove" />
        <ReasonField id={`party-remove-${party.id}`} label="Reason for removal" />
        <FormFooter state={removeState} pending={removing} label="Remove from matter" pendingLabel="Removing…" danger />
      </form>
    </>
  )
}

/** Correct or remove the parties of one matter. Adding a party is in the matter's "Add" form. */
export function MatterPartiesPanel({ matterId, parties }: { matterId: string; parties: MatterPartyEntry[] | null }) {
  const [open, setOpen] = useState<string | null>(null)
  if (!parties) return <Panel title="Parties"><EmptyState title="Parties are unavailable to your role" /></Panel>
  return (
    <Panel id="party-maintenance" title={<Heading title="Change a party" count={parties.length} />} bodyClassName="p-0">
      {parties.length ? <ul className="divide-y divide-border">
        {parties.map((party) => <li key={party.id}>
          <button type="button" onClick={() => setOpen(open === party.id ? null : party.id)} aria-expanded={open === party.id} className="grid min-h-11 w-full min-w-0 gap-0.5 px-4 py-3 text-left hover:bg-muted/40">
            <span className="min-w-0 truncate text-sm font-semibold text-foreground">{party.contact?.displayName || 'Contact restricted'}</span>
            <span className="truncate text-xs text-muted-foreground">{labelOf(MATTER_PARTY_ROLES, party.partyRole)} · {labelOf(MATTER_PARTY_SIDES, party.side)}{party.isPrimaryClient ? ' · Matter client' : ''}</span>
          </button>
          {open === party.id ? <div className="grid gap-4 border-t border-border bg-muted/20 p-4"><MatterPartyForms matterId={matterId} party={party} onDone={() => setOpen(null)} /></div> : null}
        </li>)}
      </ul> : <div className="p-4"><EmptyState title="No parties yet. Add one with the Party form above." /></div>}
    </Panel>
  )
}

function IntakePartyForms({ party, onDone }: { party: IntakePartyEntry; onDone: () => void }) {
  const [state, action, pending] = useCommand(saveIntakeParty, onDone)
  const form = useKeptForm(action, state)
  const [removeState, removeAction, removing] = useCommand(saveIntakeParty, onDone)
  const removeForm = useKeptForm(removeAction, removeState)
  return (
    <div className="grid gap-4 border-t border-border bg-muted/20 p-4">
      <form {...form} className="grid gap-4 sm:grid-cols-2">
        <input type="hidden" name="participantId" value={party.id} />
        <input type="hidden" name="intent" value="change" />
        <Choice id={`participant-role-${party.id}`} name="participantRole" label="Role" defaultValue={party.participantRole} options={INTAKE_PARTY_ROLES} />
        <TextField id={`participant-notes-${party.id}`} name="notes" label="Notes" defaultValue={party.notes ?? ''} maxLength={2000} />
        <ReasonField id={`participant-reason-${party.id}`} label="Reason for the change" className="sm:col-span-2" />
        <FormFooter state={state} pending={pending} label="Save party" className="sm:col-span-2" />
      </form>
      <form {...removeForm} className="grid gap-3 border-t border-border pt-4">
        <input type="hidden" name="participantId" value={party.id} />
        <input type="hidden" name="intent" value="remove" />
        <ReasonField id={`participant-remove-${party.id}`} label="Reason for removal" />
        <FormFooter state={removeState} pending={removing} label="Remove from intake" pendingLabel="Removing…" danger />
      </form>
    </div>
  )
}

function AddIntakePartyForm({ intakeId, onDone }: { intakeId: string; onDone: () => void }) {
  const [state, action, pending] = useCommand(saveIntakeParty, onDone)
  const form = useKeptForm(action, state)
  return (
    <form {...form} className="grid gap-4 border-t border-border bg-muted/20 p-4 sm:grid-cols-2">
      <input type="hidden" name="intakeId" value={intakeId} />
      <input type="hidden" name="intent" value="add" />
      <div className="sm:col-span-2"><SearchableOptionSelect id={`participant-contact-${intakeId}`} name="contactId" label="Contact" emptyLabel="Choose a contact" required kind="contact" options={[]} /></div>
      <Choice id={`participant-new-role-${intakeId}`} name="participantRole" label="Role" defaultValue="adverse_party" options={INTAKE_PARTY_ROLES} />
      <TextField id={`participant-new-notes-${intakeId}`} name="notes" label="Notes" maxLength={2000} />
      <FormFooter state={state} pending={pending} label="Add party" pendingLabel="Adding…" className="sm:col-span-2" />
    </form>
  )
}

/** Parties named on each open intake: add one, correct its role, or remove it. */
export function IntakePartiesPanel({ intakes }: { intakes: IntakeWithParties[] | null }) {
  const [open, setOpen] = useState<string | null>(null)
  const close = () => setOpen(null)
  if (!intakes) return <div className="p-4"><EmptyState title="Intake parties are unavailable to your role" /></div>
  if (!intakes.length) return <div className="p-4"><EmptyState title="No open intakes" /></div>
  return (
    <ul className="divide-y divide-border border-t border-border">
      {intakes.map((intake) => <li key={intake.id} className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-4 py-3">
          <div className="min-w-0">
            <h3 className="min-w-0 truncate text-sm font-semibold text-foreground">{intake.primaryContact?.displayName || intake.title}</h3>
            <p className="truncate text-xs text-muted-foreground">{intake.intakeNumber} · {statusLabel(intake.status)} · {intake.participants.length === 1 ? '1 party' : `${intake.participants.length} parties`}</p>
          </div>
          <Track><button type="button" onClick={() => setOpen(open === `add-${intake.id}` ? null : `add-${intake.id}`)} aria-pressed={open === `add-${intake.id}`} className={trackItemClass(open === `add-${intake.id}`)}><Plus className="size-3.5" aria-hidden="true" />Add party</button></Track>
        </div>
        {open === `add-${intake.id}` ? <AddIntakePartyForm intakeId={intake.id} onDone={close} /> : null}
        {intake.participants.length ? <ul className="divide-y divide-border border-t border-border">
          {intake.participants.map((party) => <li key={party.id}>
            <button type="button" onClick={() => setOpen(open === party.id ? null : party.id)} aria-expanded={open === party.id} className="flex min-h-11 w-full min-w-0 items-center justify-between gap-3 px-4 py-2.5 pl-8 text-left hover:bg-muted/40">
              <span className="min-w-0 truncate text-sm text-foreground">{party.contact?.displayName || 'Contact restricted'}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{labelOf(INTAKE_PARTY_ROLES, party.participantRole)}</span>
            </button>
            {open === party.id ? <IntakePartyForms party={party} onDone={close} /> : null}
          </li>)}
        </ul> : null}
      </li>)}
    </ul>
  )
}
