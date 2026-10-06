import * as Contacts from 'expo-contacts';
import { randomUUID } from 'expo-crypto';
import { getDb } from '@/db';
import { planImport, type DeviceContact, type ImportPlan } from '@/lib/contact-import';
import * as contacts from './contacts';

/**
 * Import the OS address book into the local `contacts` table (spec § 7).
 *
 * Device-canonical and local-only: nothing here touches the network. Names and
 * numbers land in SQLite and stay there. `phone_hash` is left null — hashing for
 * the discovery directory belongs with the `importContacts` RPC that consumes it
 * (spec § 10 Phase 2), and a hash with no key agreed would be a column nobody
 * can use. The planning rules (dedupe, normalisation, never overwrite) live in
 * `lib/contact-import.ts`.
 */

const PAGE_SIZE = 500;

export type ImportOutcome =
    | { status: 'denied' }
    | { status: 'done'; plan: ImportPlan };

/** Ask for permission (a no-op once granted) and import. */
export async function importDeviceContacts(callingCode?: string): Promise<ImportOutcome> {
    const { status } = await Contacts.requestPermissionsAsync();
    if (status !== Contacts.PermissionStatus.GRANTED) return { status: 'denied' };

    const device: DeviceContact[] = [];
    let offset = 0;
    for (;;) {
        const page = await Contacts.getContactsAsync({
            fields: [Contacts.Fields.PhoneNumbers],
            pageSize: PAGE_SIZE,
            pageOffset: offset,
        });
        device.push(...page.data);
        if (!page.hasNextPage) break;
        offset += PAGE_SIZE;
    }

    const plan = planImport(device, existingNumbers(), callingCode);
    for (const candidate of plan.toInsert) {
        contacts.upsert({
            id: randomUUID(),
            name: candidate.name,
            phone_e164: candidate.e164,
            phone_hash: null,
            avatar_uri: null,
            lifecycle_status: 'active',
            last_interaction_ts: null,
            cadence_days: null,
            relationship_score: null,
            target_uid: null,
        });
    }
    return { status: 'done', plan };
}

function existingNumbers(): Set<string> {
    const { rows } = getDb().executeSync(
        `SELECT phone_e164 FROM contacts WHERE phone_e164 IS NOT NULL`,
    );
    return new Set((rows ?? []).map((r) => String(r.phone_e164)));
}
