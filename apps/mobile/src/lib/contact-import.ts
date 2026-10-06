import { toE164 } from './phone';

/**
 * Planning half of the address-book import — which device contacts become rows.
 *
 * **Pure.** `services/contact-import.ts` reads the OS address book and writes
 * SQLite; this decides what to write, so the rules that can silently lose or
 * duplicate a contact are under test.
 *
 * ## Rules
 *
 * - **One row per contact, keyed by number.** `contacts.phone_e164` is unique, so
 *   a person with three cards, or two people sharing a landline, collapse to the
 *   first one seen rather than failing the whole import on a constraint error.
 * - **A contact's first number that normalises wins**, primary-flagged numbers
 *   first. The rest are dropped: the schema holds one number per contact.
 * - **Existing rows are never touched.** The device is canonical for a contact
 *   once it is here — the user may have renamed it or filed notes on it — so a
 *   re-import only adds what is new.
 * - **No number, no row.** An address book is full of email-only cards; the app
 *   is a call app and has nothing to key them by.
 */

/** The slice of an `expo-contacts` `Contact` this reads. */
export interface DeviceContact {
    id?: string;
    name?: string;
    phoneNumbers?: readonly { number?: string; isPrimary?: boolean }[];
}

export interface ImportCandidate {
    name: string;
    e164: string;
}

export interface ImportPlan {
    toInsert: ImportCandidate[];
    /** Numbers already in the address book, or repeated within this import. */
    skippedDuplicate: number;
    /** Contacts with no number this could place in E.164. */
    skippedNoNumber: number;
}

export function planImport(
    contacts: readonly DeviceContact[],
    existingE164: ReadonlySet<string>,
    callingCode?: string,
): ImportPlan {
    const seen = new Set(existingE164);
    const plan: ImportPlan = { toInsert: [], skippedDuplicate: 0, skippedNoNumber: 0 };

    for (const contact of contacts) {
        const numbers = [...(contact.phoneNumbers ?? [])].sort(
            (a, b) => Number(b.isPrimary ?? false) - Number(a.isPrimary ?? false),
        );
        let e164: string | null = null;
        for (const entry of numbers) {
            e164 = entry.number ? toE164(entry.number, callingCode) : null;
            if (e164) break;
        }
        if (!e164) {
            plan.skippedNoNumber += 1;
            continue;
        }
        if (seen.has(e164)) {
            plan.skippedDuplicate += 1;
            continue;
        }
        seen.add(e164);
        plan.toInsert.push({ name: (contact.name ?? '').trim(), e164 });
    }
    return plan;
}

/** "Imported 12 contacts · 3 already here · 5 without a number" for the toast. */
export function summarizeImport(plan: ImportPlan): string {
    const added = plan.toInsert.length;
    const parts = [`Imported ${added} contact${added === 1 ? '' : 's'}`];
    if (plan.skippedDuplicate > 0) parts.push(`${plan.skippedDuplicate} already here`);
    if (plan.skippedNoNumber > 0) parts.push(`${plan.skippedNoNumber} without a usable number`);
    return parts.join(' · ');
}
