import type { MergedPerson } from '@vox-pop/shared/types/people';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { toast } from '@/components/Toast';
import type { InboxRow } from '@/db';
import { queryKeys } from '@/lib/query-keys';
import { listCachedByCallers } from '@/services/inbox';
import * as people from '@/services/people';
import {
    emptyPersonNotes,
    personReplyAuthorUids,
    toPersonRows,
    type PersonNotes,
    type PersonRow,
} from '@/services/people-wire';

/**
 * Relationships data hooks — the Relationships tab's read/write path.
 *
 * **Network-first here, unlike the inbox.** There is no `placeholderData` from
 * SQLite for the roster, because there is no local table for it — see the note in
 * `services/people.ts` for why mirroring a full-roster GET with no delta endpoint
 * would be a table that can only be replaced wholesale. The per-person CRM state
 * below IS mirrored, and does paint from the cache first.
 *
 * The device-contact join is applied on READ rather than inside the query, so the
 * React Query entry holds exactly what the BFF said and the address book can
 * change (an import, a rename) without invalidating a network cache.
 */

/** What `usePeople` hands back before any request has succeeded. */
const EMPTY_PEOPLE: MergedPerson[] = [];

/**
 * The viewer's audience, merges applied and joined against the address book.
 *
 * Deliberately unpaginated: `GET /people` returns the whole roster (it is a
 * rollup, not a feed), which is also what lets the list sort and search
 * client-side without a request per keystroke — the same posture web's
 * `PeopleListPanel` takes.
 */
export function usePeople() {
    // Gated on a resolved session, for the same reason the inbox feed is: a cold
    // start would otherwise fire before the session store has restored the user, 401, and
    // burn both retries. See the note in `use-inbox.ts`.
    const { user } = useAuth();
    const queryClient = useQueryClient();

    const query = useQuery<MergedPerson[]>({
        queryKey: queryKeys.people.list(),
        queryFn: () => people.fetchPeople(),
        enabled: user != null,
        // Nothing else refreshes this entry. The inbox is kept current by the
        // sync engine's pulls into SQLite; the roster has no table (see
        // `services/people.ts`), so it is only as fresh as its last fetch. Opt
        // in to the foreground refetch (`focusManager` in `lib/query-client.ts`).
        refetchOnWindowFocus: true,
    });

    // Bumped every time the screen gains focus, to re-read the address book.
    // The join's inputs are the roster AND the local `contacts` table, but only
    // the roster is a dependency React can see — and structural sharing hands
    // back the same array when a refetch finds nothing new. Without this, an
    // import or a rename on the address-book screen never reached this list.
    const [contactsEpoch, setContactsEpoch] = useState(0);

    // Tabs stay mounted, so `useQuery`'s refetch-on-mount fires once per
    // session, not once per visit. Returning to the tab (or backing out of the
    // address book) is the moment the user expects a current list: re-join the
    // contacts, and refetch the roster if it has gone stale. `stale: true`
    // keeps tab-hopping inside `staleTime` from costing a request each time.
    useFocusEffect(
        useCallback(() => {
            setContactsEpoch((epoch) => epoch + 1);
            if (user == null) return;
            void queryClient.refetchQueries({
                queryKey: queryKeys.people.list(),
                exact: true,
                stale: true,
            });
        }, [queryClient, user]),
    );

    const persons = query.data ?? EMPTY_PEOPLE;
    // `listContactsForJoin` is two synchronous JSI reads, so re-running it
    // whenever the roster changes (or the screen refocuses) is cheaper than any
    // cache we could build around it.
    const rows = useMemo(
        () => toPersonRows(persons, people.listContactsForJoin()),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `contactsEpoch` is the re-read signal, not an input
        [persons, contactsEpoch],
    );

    return { ...query, rows };
}

/**
 * One person, resolved out of the roster.
 *
 * Reads the same query key the list screen mounts, so React Query serves both
 * from one request. Looked up by uid rather than passed through navigation
 * because a route param survives a reload and an object does not — and because
 * the uid is what every write below is keyed by.
 *
 * `null` while loading OR when the uid is genuinely absent (a person merged away
 * under someone else, a deep link to a deleted account); `isLoading` distinguishes
 * them for the caller.
 */
export function usePerson(targetUid: string | undefined) {
    const { rows, ...query } = usePeople();
    const row = useMemo(
        () =>
            targetUid == null
                ? null
                : (rows.find((candidate) => candidate.person.profile.id === targetUid) ?? null),
        [rows, targetUid],
    );
    return { ...query, row };
}

/**
 * The viewer's private notes, tags and label for a person.
 *
 * Paints from `crm_enrichment_mirror` on the first frame (op-sqlite is
 * synchronous over JSI, so this is free) and refreshes behind it —
 * `placeholderData`, not `initialData`, so the fetch actually happens. A failed
 * refresh leaves the mirrored copy on screen rather than blanking a notes field
 * someone is reading.
 */
export function usePersonNotes(targetUid: string | undefined) {
    const { user } = useAuth();

    const query = useQuery<PersonNotes>({
        queryKey: queryKeys.people.notes(targetUid ?? ''),
        queryFn: () => people.fetchNotes(targetUid!),
        placeholderData: () =>
            (targetUid ? people.readCachedNotes(targetUid) : null) ?? emptyPersonNotes(),
        enabled: user != null && targetUid != null,
    });

    return { ...query, notes: query.data ?? emptyPersonNotes() };
}

/**
 * The person's recent voicemails, from the cache the inbox already populated.
 *
 * A query rather than a bare `useMemo` so it re-reads when something invalidates
 * — the same shape `useReply` uses for a cache-only read. `enabled` is left on:
 * the "fetch" is a local SELECT, and there is nothing to gate on a session.
 */
export function usePersonActivity(row: PersonRow | null) {
    const authorUids = useMemo(() => (row ? personReplyAuthorUids(row) : []), [row]);
    const targetUid = row?.person.profile.id ?? '';

    const query = useQuery<InboxRow[]>({
        queryKey: queryKeys.people.activity(targetUid),
        queryFn: async () => listCachedByCallers(authorUids),
        placeholderData: () => listCachedByCallers(authorUids),
        enabled: authorUids.length > 0,
    });

    return query.data ?? [];
}

/**
 * ── Writes ─────────────────────────────────────────────────────────────────
 *
 * All three CRM fields go through `queuePersonEnrichment`: local mirror write,
 * then an outbox row, then a kicked flush (`services/people.ts`). So they resolve
 * as soon as the edit is durable on the device — the save indicators say "Saved"
 * offline, which is true, and delivery is the outbox's problem.
 *
 * That also means there is nothing to roll back: unlike the inbox's archive
 * toggle, a queued write is not a claim about the server that might turn out
 * false. What each hook still owns is publishing the new value into the caches
 * that render it.
 */

/** Patch the notes cache in place, leaving the fields a write didn't touch. */
function patchCachedNotes(
    queryClient: ReturnType<typeof useQueryClient>,
    targetUid: string,
    patch: Partial<PersonNotes>,
): void {
    queryClient.setQueryData<PersonNotes>(queryKeys.people.notes(targetUid), (prev) => ({
        ...(prev ?? emptyPersonNotes()),
        ...patch,
    }));
}

/**
 * Save the viewer's notes about a person.
 *
 * **A plain async callback, not a `useMutation`** — the same reason
 * `useSaveReplyNotes` is: `NotesField` flushes a pending edit from its unmount
 * cleanup, and on mobile the thing that unmounts it is navigating away, so the
 * save has to outlive the component that started it. A mutation observer is torn
 * down at exactly that moment, and the field already owns the saving/saved/error
 * state a mutation would duplicate.
 */
export function useSavePersonNotes() {
    const queryClient = useQueryClient();

    return useCallback(
        async (targetUid: string, notes: string) => {
            people.queuePersonEnrichment(targetUid, { notes });
            patchCachedNotes(queryClient, targetUid, { notes });
        },
        [queryClient],
    );
}

/**
 * Save the viewer's own label for a person.
 *
 * Also patches the roster, because the label is what the list row renders: the
 * title, the avatar initials, sorting and search all read it. Patching rather
 * than invalidating means the rename shows up without a refetch — and without
 * the list momentarily reverting to the old name while one runs.
 */
export function useSavePersonDisplayName() {
    const queryClient = useQueryClient();

    return useCallback(
        async (targetUid: string, displayName: string) => {
            people.queuePersonEnrichment(targetUid, { displayName });
            patchCachedNotes(queryClient, targetUid, { displayName });
            queryClient.setQueryData<MergedPerson[]>(queryKeys.people.list(), (prev) =>
                prev?.map((person) =>
                    person.profile.id === targetUid
                        ? // '' clears the label, and the field is `.optional()`
                          // on the view — so an empty string must become absent,
                          // or `personLabel` would return '' instead of falling
                          // through to the handle.
                          { ...person, viewerDisplayName: displayName || undefined }
                        : person,
                ),
            );
        },
        [queryClient],
    );
}

/**
 * Add or remove a tag.
 *
 * Takes the whole next array rather than one tag: the endpoint's `tags` is a
 * replace-the-array field (only *omitting* it leaves it alone), so the caller has
 * to compute the result anyway and hiding that here would invite a lost update.
 */
export function useSavePersonTags() {
    const queryClient = useQueryClient();

    return useCallback(
        (targetUid: string, tags: readonly string[]) => {
            const next = [...tags];
            try {
                people.queuePersonEnrichment(targetUid, { tags: next });
            } catch (err) {
                // The only failure mode is a payload the server would reject —
                // over 50 tags, or one over 64 characters. Report it instead of
                // showing a tag that was never stored.
                console.error('[use-people] failed to queue tags', err);
                toast.error("Couldn't save tags");
                return;
            }
            patchCachedNotes(queryClient, targetUid, { tags: next });
        },
        [queryClient],
    );
}

/**
 * Declare two people to be the same person.
 *
 * A real mutation, unlike the CRM writes: it needs the network (see
 * `services/people.ts`), and it changes which rows the roster HAS, so both the
 * roster and the merge map behind it are invalidated rather than patched — the
 * collapse is the server's map applied to the server's list, and hand-computing
 * the result here would be a second implementation of `collapsePeopleByMergeMap`.
 */
export function useMergePerson() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ primaryUid, alternateUid }: { primaryUid: string; alternateUid: string }) =>
            people.mergePerson(primaryUid, alternateUid),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.people.all });
            toast.success('Merged into one person');
        },
        onError: (err) => {
            console.error('[use-people] merge failed', err);
            toast.error("Couldn't merge — check your connection");
        },
    });
}
