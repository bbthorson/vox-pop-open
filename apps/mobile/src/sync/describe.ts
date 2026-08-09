import type { OutboxRow } from '@/db';
import { PersonNotesPatchSchema } from '@/services/people-wire';
import { ScreeningRowPayloadSchema } from './screening-wire';

/**
 * Turning a stuck outbox row into something a person can act on — pure, so the
 * one screen in the app whose whole job is "explain what went wrong" is not
 * itself untested.
 *
 * A retired row is a change the user made, saw applied, and does not know was
 * never saved. `entity: 'crm_enrichment', op: 'upsert', entity_id: 'aB3xY…'`
 * describes that to a maintainer and to nobody else, so this maps it back to
 * the action it came from — "Notes and tags", "Screening rule for +1 415 …" —
 * in the vocabulary of the screen the user was on.
 *
 * Payloads are re-parsed rather than trusted: the row is stuck, and a malformed
 * payload is one of the reasons it might be. Every branch degrades to the
 * generic label rather than throwing, because a row that cannot be described is
 * precisely the one that must still be listed and discardable.
 */

export interface OutboxDescription {
    /** What the user did, in their words. */
    title: string;
    /** Which thing it was — a number, a name, an id. Empty when unknowable. */
    subject: string;
}

export function describeOutboxRow(row: OutboxRow): OutboxDescription {
    switch (row.entity) {
        case 'screening':
            return row.op === 'delete'
                ? { title: 'Removed a screening rule', subject: '' }
                : { title: 'Screening rule', subject: screeningSubject(row) };
        case 'crm_enrichment':
            switch (row.op) {
                case 'delete':
                    return { title: 'Cleared notes and tags', subject: '' };
                // A `merge` carries a note written before this contact had a Vox
                // Pop account, so naming it as an ordinary edit would understate
                // what is stuck: this is the write that gets a device-only note
                // off the device for the first time.
                case 'merge':
                    return { title: 'Notes saved before this contact was matched', subject: '' };
                default:
                    return { title: 'Notes and tags', subject: crmSubject(row) };
            }
        default:
            return { title: 'Unsaved change', subject: row.entity_id };
    }
}

/** The rule's number, which is what the screening list shows. */
function screeningSubject(row: OutboxRow): string {
    const parsed = ScreeningRowPayloadSchema.safeParse(safeJson(row.payload));
    if (!parsed.success) return '';
    const { e164, label } = parsed.data;
    return label ? `${label} · ${e164}` : e164;
}

/**
 * Which fields the write carried.
 *
 * The target uid is not shown: it is an opaque identifier the user has never
 * seen, and the person's name lives in the contacts table this module cannot
 * reach (it is pure). Naming the fields is the honest half — it tells the user
 * which edit is at risk, which is what they need to decide between retry and
 * discard.
 */
function crmSubject(row: OutboxRow): string {
    const parsed = PersonNotesPatchSchema.safeParse(safeJson(row.payload));
    if (!parsed.success) return '';
    const fields: string[] = [];
    if (parsed.data.notes !== undefined) fields.push('notes');
    if (parsed.data.tags !== undefined) fields.push('tags');
    if (parsed.data.displayName !== undefined) fields.push('name');
    return fields.join(', ');
}

function safeJson(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}
