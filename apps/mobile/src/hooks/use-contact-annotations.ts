import { useCallback, useState } from 'react';
import type { ContactRow } from '@/db';
import { parseTags } from '@/lib/tags';
import * as contacts from '@/services/contacts';

/**
 * The private notes and tags on an address-book contact who is **not** on Vox
 * Pop.
 *
 * ## Why this exists next to `/people/[uid]`
 *
 * Per-person CRM is backend-canonical and lives on `/people/[uid]`, against
 * `POST /people/{targetUid}/notes` — that is the right home for annotations
 * about someone with an account, and `services/people.ts` owns it.
 *
 * What it cannot cover is the rest of the address book. `/people` is the
 * **audience rollup**: everyone who has replied. A number you imported and have
 * never heard from has no entry there, no `targetUid` to key a document by, and
 * therefore nowhere at all to write "plumber, quoted £400". A contacts app that
 * refuses that is not a contacts app, so migrations v5/v6 gave `contacts` its
 * own `notes` and `tags` columns for exactly those people.
 *
 * The split follows the same rule § 3 applies to everything else — whoever owns
 * the record owns the field:
 *
 *   | `target_uid` | Annotations live in     | Canonical | Syncs |
 *   |--------------|-------------------------|-----------|-------|
 *   | null         | `contacts.notes`/`tags` | device    | no    |
 *   | present      | `crm_enrichment_mirror` | BFF       | yes   |
 *
 * This hook serves only the first row; the contact screen renders it only in
 * that case and points at `/people/[uid]` otherwise, so the two editors never
 * both exist for one person. `contacts.resolveTargetUid` is the single
 * transition, and it moves both fields across rather than copying them.
 *
 * ## The FTS re-index
 *
 * `contacts.setLocalNotes` / `setLocalTags` re-index `contacts_fts` inside their
 * own transaction. The Attic (spec § 5) exists so archived contacts stay
 * findable, "findable" explicitly includes by notes and tags, and a write that
 * skipped the index would give you text you can read on this screen and cannot
 * search for — on exactly the contacts whose names nobody remembers.
 */

export interface ContactAnnotations {
    notes: string;
    tags: string[];
    /**
     * Persist the notes. Resolves once the LOCAL write is durable — which here
     * is the whole of it, since a contact with no account has nothing to sync
     * to. See the `NotesField` header for why that still reads as "Saved".
     */
    saveNotes: (notes: string) => Promise<void>;
    /** Replace the tag list. Same locality. */
    saveTags: (tags: string[]) => void;
}

export function useContactAnnotations(contact: ContactRow | null): ContactAnnotations {
    const contactId = contact?.id ?? null;
    // A contact WITH an account is served by `/people/[uid]`, so this hook has
    // nothing to read: returning its device columns would show a stale copy of
    // annotations that moved to the mirror at resolution.
    const isLocal = contact != null && contact.target_uid == null;

    // op-sqlite is synchronous over JSI, so this is a plain read rather than a
    // query — the same thing every other screen in the app does.
    const read = useCallback((): { notes: string; tags: string[] } => {
        if (!contactId || !isLocal) return { notes: '', tags: [] };
        const row = contacts.getById(contactId);
        return { notes: row?.notes ?? '', tags: parseTags(row?.tags) };
    }, [contactId, isLocal]);

    // Seeded lazily so the first paint already has the stored values (no flash
    // of an empty field), then re-read if the screen is pointed at another
    // contact. `NotesField` owns the note text while it is being edited and
    // takes this only as a starting point; the tag row renders from it directly.
    const [state, setState] = useState(read);
    const [prevRead, setPrevRead] = useState(() => read);
    if (prevRead !== read) {
        setPrevRead(() => read);
        setState(read());
    }

    const saveNotes = useCallback(
        async (notes: string) => {
            // `NotesField`'s unmount flush fires from a closure that outlives
            // the screen, so this can run after the row is gone — or after a
            // resolution moved the field out from under it.
            if (!contact || !isLocal) return;
            contacts.setLocalNotes(contact.id, notes);
            setState((prev) => ({ ...prev, notes }));
        },
        [contact, isLocal],
    );

    const saveTags = useCallback(
        (tags: string[]) => {
            if (!contact || !isLocal) return;
            contacts.setLocalTags(contact.id, tags);
            setState((prev) => ({ ...prev, tags }));
        },
        [contact, isLocal],
    );

    return { notes: state.notes, tags: state.tags, saveNotes, saveTags };
}
