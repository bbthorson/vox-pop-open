/**
 * People / Relationships — the product decisions the People surfaces share.
 *
 * Everything here was born in `apps/web` (`src/lib/person-label.ts`, the
 * `PEOPLE_SORT_OPTIONS` block in `src/config/dashboard-controls.ts`, and the
 * sort/filter `useMemo` inside `PeopleListPanel.tsx`) and moved here when
 * `apps/mobile` grew the same screen. Same reasoning as `REPLY_VIEW_OPTIONS`
 * before it: apps/mobile cannot import from apps/web, and **two copies of a
 * product decision is two answers** — a contact that sorts under one name on
 * the dashboard and another on the phone is a bug with no single place to fix.
 *
 * Pure TypeScript, no Zod: these are rules over shapes that
 * `types/views.ts` already validates.
 */

import type { EnrichedReplier } from './views';

// ── Naming ───────────────────────────────────────────────────────────────────

/**
 * The surface's name in navigation and panel titles, on web and mobile.
 *
 * Decided 2026-09-23 (surface audit C1) after the tab had drifted between
 * "People" and "Relationships". Code identifiers (`people.ts`, `GET /people`,
 * the `people-list` query key) keep their names; this is the word users see.
 * `/people` and `?tab=people` stay as redirects to it.
 */
export const RELATIONSHIPS_TAB_LABEL = 'Relationships';

/**
 * What one row on that surface is called in apps/web copy ("No contacts yet",
 * "Add notes about this contact"). apps/mobile already uses "contact" for the
 * device address book (`app/contacts/`), so it does not use this noun for a
 * relationship.
 */
export const RELATIONSHIP_RECORD_NOUN = 'contact';


/** Shown when a person has no label of any kind — see {@link personLabel}. */
export const ANONYMOUS_PERSON_LABEL = 'Anonymous';

/**
 * The fields naming a person depends on.
 *
 * Structural rather than `EnrichedReplier` so partially-built objects work —
 * the detail panes call this with a freshly-edited label spliced in, before any
 * list refresh has produced a whole replier.
 */
export interface PersonLabelSource {
    profile: {
        handle?: string | null;
        displayName?: string | null;
    };
    viewerDisplayName?: string;
}

/**
 * What to call a person in the CRM, in descending order of how much the
 * viewing creator meant it:
 *
 *   1. `viewerDisplayName` — the label this creator typed for this person.
 *   2. `profile.displayName` — the target's own chosen name.
 *   3. `profile.handle` — their address.
 *   4. "Anonymous".
 *
 * The viewer's label wins because a caller-ID voicemail mints a `users/` doc
 * with `handle: ''` (`ensureUserForPhone`), so before this every phone replier
 * fell straight through to "Anonymous" and a roster of them was
 * indistinguishable. See `specs/future/contact-creation.md` § 4.
 *
 * Every surface that names a person must go through here — list rows, the
 * detail header, avatar initials, sorting and search — or the same contact
 * appears under two different names on one screen.
 *
 * apps/mobile has one extra rung: a name from the **device address book**,
 * which is device-canonical (`specs/future/mobile-app.md` § 3) and therefore
 * cannot live in a shared schema. It slots in below `viewerDisplayName` and
 * above the rest — see `relationshipLabel` in `apps/mobile/src/services/people-wire.ts`.
 */
export function personLabel(person: PersonLabelSource): string {
    return (
        person.viewerDisplayName ||
        person.profile.displayName ||
        person.profile.handle ||
        ANONYMOUS_PERSON_LABEL
    );
}

/**
 * The label, but empty rather than "Anonymous" when nothing is set — for
 * sorting and for search, where the placeholder is not something the user
 * typed and should not be matched against or ordered by.
 */
export function personLabelOrEmpty(person: PersonLabelSource): string {
    return person.viewerDisplayName || person.profile.displayName || person.profile.handle || '';
}

// ── Sorting & filtering ──────────────────────────────────────────────────────

export type PeopleSortKey = 'recent' | 'replies' | 'name';

export const PEOPLE_SORT_OPTIONS: readonly { value: PeopleSortKey; label: string }[] = [
    { value: 'recent', label: 'Recent' },
    { value: 'replies', label: 'Most Active' },
    { value: 'name', label: 'Name' },
];

export const DEFAULT_PEOPLE_SORT: PeopleSortKey = 'recent';

/**
 * Parse a sort value off a URL, falling back to the default for anything
 * unrecognized — the argument is a query parameter, which is to say untrusted
 * input from a link, and an unknown one is a list to render, not a crash.
 * Mirrors `promptSortFromParam` in `./prompts`.
 */
export function peopleSortFromParam(raw: string | null | undefined): PeopleSortKey {
    return PEOPLE_SORT_OPTIONS.some((o) => o.value === raw)
        ? (raw as PeopleSortKey)
        : DEFAULT_PEOPLE_SORT;
}

export type PeopleRelationshipFilter = 'all' | 'mutual' | 'follows_you' | 'you_follow';

export const PEOPLE_RELATIONSHIP_OPTIONS: readonly { value: PeopleRelationshipFilter; label: string }[] = [
    { value: 'all', label: 'Everyone' },
    { value: 'mutual', label: 'Mutual' },
    { value: 'follows_you', label: 'Follows you' },
    { value: 'you_follow', label: 'You follow' },
];

export const DEFAULT_PEOPLE_FILTER: PeopleRelationshipFilter = 'all';

/** Parse a relationship filter value off a URL, falling back to `'all'`. */
export function peopleFilterFromParam(raw: string | null | undefined): PeopleRelationshipFilter {
    return PEOPLE_RELATIONSHIP_OPTIONS.some((o) => o.value === raw)
        ? (raw as PeopleRelationshipFilter)
        : DEFAULT_PEOPLE_FILTER;
}

/** Does a person's cached AT Protocol relationship satisfy the selected filter? */
export function matchesRelationshipFilter(
    filter: PeopleRelationshipFilter,
    relationship?: { followsYou: boolean; youFollow: boolean } | null,
): boolean {
    if (filter === 'all') return true;
    if (!relationship) return false;
    switch (filter) {
        case 'mutual':
            return relationship.followsYou && relationship.youFollow;
        case 'follows_you':
            return relationship.followsYou;
        case 'you_follow':
            return relationship.youFollow;
        default:
            return true;
    }
}

/** Badge copy for an AT Protocol relationship (no follower counts). */
export function relationshipBadgeLabel(
    relationship?: { followsYou: boolean; youFollow: boolean } | null,
    isOrg = false,
): string | null {
    if (!relationship) return null;
    if (relationship.followsYou && relationship.youFollow) return 'Mutual';
    if (relationship.followsYou) return isOrg ? 'Follows org' : 'Follows you';
    if (relationship.youFollow) return isOrg ? 'Org follows' : 'You follow';
    return null;
}

/**
 * What ordering a person needs, projected by the caller.
 *
 * `label` is passed in rather than derived, because the two surfaces resolve it
 * differently (mobile folds in the device address book) and **sorting must use
 * the label that is actually on screen** — otherwise the alphabet disagrees
 * with the list it is ordering.
 */
export interface PersonSortFields {
    /** The rendered label, or '' when the person has no name of any kind. */
    label: string;
    totalReplies: number;
    /** ISO date string. */
    lastReplyDate: string;
}

/** Comparator for `sortBy`, for use with `Array.prototype.sort`. */
export function comparePeopleBy(
    sortBy: PeopleSortKey,
    a: PersonSortFields,
    b: PersonSortFields,
): number {
    switch (sortBy) {
        case 'replies':
            return b.totalReplies - a.totalReplies;
        case 'name': {
            // Unnamed people sort last instead of clumping at the top on the
            // empty string — "Anonymous" isn't a name anyone chose, so it
            // shouldn't win the alphabet.
            if (!a.label !== !b.label) return a.label ? -1 : 1;
            return a.label.localeCompare(b.label);
        }
        case 'recent':
        default:
            return timestampOf(b.lastReplyDate) - timestampOf(a.lastReplyDate);
    }
}

/**
 * Does this person match a search box?
 *
 * Matches the name **as displayed** (so a creator finds a phone contact by the
 * label they gave it) and the phone number; both are routinely blank. An empty
 * query matches everything, so callers can pass the raw input.
 */
export function matchesPersonQuery(
    query: string,
    fields: { label: string; phoneNumber?: string | null },
): boolean {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
        fields.label.toLowerCase().includes(q) ||
        (fields.phoneNumber ?? '').toLowerCase().includes(q)
    );
}

// ── Identity merge ───────────────────────────────────────────────────────────

/**
 * Scheme prefix for a user-id entry in `PersonEnrichmentRecord.aliases`.
 *
 * The writer is `uidAlias()` in `@vox-pop/hosted`'s person-enrichments service;
 * this is the reader's copy, because `packages/hosted` is a closed server-tier
 * package that no client can import. Aliases are deliberately multi-scheme
 * (`uid:` / `did:` / `handle:` / `tel:` / `mailto:`), so a client collapsing the
 * people list has to filter to the scheme it can resolve rather than assuming
 * every alias is a uid.
 */
export const UID_ALIAS_PREFIX = 'uid:';

/** A person, after the viewer's merges have been folded in. */
export interface MergedPerson extends EnrichedReplier {
    /**
     * Other uids this viewer has declared to be the same person. Empty for the
     * overwhelming majority of rows. Consumers that query per-author data (an
     * activity timeline) must include these, or a merged identity's replies
     * disappear from the person they were merged into.
     */
    aliasUids: string[];
}

/**
 * Apply `GET /people/merge-map` over `GET /people`.
 *
 * The BFF deliberately does not do this itself: the merge map is tier-2,
 * per-viewer app state, and the canonical people projection stays ignorant of
 * it (see the endpoint's own description). So the collapse is the client's job,
 * and this is the one implementation of it.
 *
 * The rules, in order:
 *
 *   - Only `uid:` aliases participate. A `tel:` alias from a future contact
 *     import names the same person but is not a row in this list.
 *   - **Merges are followed transitively.** Merging B into A and then C into B
 *     must leave one row, not two — so aliases resolve to a root. An edge that
 *     would close a cycle (only reachable from hand-edited data; the endpoint
 *     writes one direction) is dropped as it is read, which keeps resolution
 *     order-independent instead of leaving two rows each claiming the other.
 *   - The **primary's row represents the group**: its profile, its phone, its
 *     label. Rollups are recombined across the whole group — replies summed,
 *     `firstReplyAt` earliest, `lastReplyDate` latest — because those are
 *     all-time facts about a person, and the person is now one person.
 *   - An alias uid with no row in the list still lands in `aliasUids`. The
 *     account may be deleted (the projection drops those) while its replies sit
 *     in a client's cache, and the activity timeline should still find them.
 *   - A primary with no row of its own keeps its group but is represented by
 *     its busiest member, so a merge into a since-deleted account degrades to
 *     "shown under the other name" rather than vanishing.
 */
export function collapsePeopleByMergeMap(
    people: readonly EnrichedReplier[],
    mergeMap: Readonly<Record<string, readonly string[]>>,
): MergedPerson[] {
    const aliasToPrimary = new Map<string, string>();
    for (const [primaryUid, aliases] of Object.entries(mergeMap)) {
        for (const alias of aliases) {
            if (!alias.startsWith(UID_ALIAS_PREFIX)) continue;
            const aliasUid = alias.slice(UID_ALIAS_PREFIX.length);
            // A self-alias is meaningless, and an edge whose primary already
            // resolves back to this alias would make the two rows collapse into
            // each other depending on which was walked first.
            if (!aliasUid || aliasUid === primaryUid) continue;
            if (resolvePrimary(primaryUid, aliasToPrimary) === aliasUid) continue;
            aliasToPrimary.set(aliasUid, primaryUid);
        }
    }

    if (aliasToPrimary.size === 0) {
        return people.map((person) => ({ ...person, aliasUids: [] }));
    }

    /** Group members in list order, keyed by the root primary uid. */
    const groups = new Map<string, EnrichedReplier[]>();
    /** Every uid claimed by a group, including ones absent from `people`. */
    const groupUids = new Map<string, Set<string>>();
    /** Group order = first appearance, so an un-merged list keeps its order. */
    const order: string[] = [];

    function groupFor(primaryUid: string): { rows: EnrichedReplier[]; uids: Set<string> } {
        let rows = groups.get(primaryUid);
        if (!rows) {
            rows = [];
            groups.set(primaryUid, rows);
            groupUids.set(primaryUid, new Set([primaryUid]));
            order.push(primaryUid);
        }
        return { rows, uids: groupUids.get(primaryUid)! };
    }

    // Seed from the map first so declared aliases with no row still register.
    for (const [aliasUid, primaryUid] of aliasToPrimary) {
        const root = resolvePrimary(primaryUid, aliasToPrimary);
        groupFor(root).uids.add(aliasUid);
    }

    for (const person of people) {
        const root = resolvePrimary(person.profile.id, aliasToPrimary);
        const group = groupFor(root);
        group.rows.push(person);
        group.uids.add(person.profile.id);
    }

    const collapsed: MergedPerson[] = [];
    for (const primaryUid of order) {
        const rows = groups.get(primaryUid)!;
        if (rows.length === 0) continue; // a group of nothing but absent uids

        const representative =
            rows.find((row) => row.profile.id === primaryUid) ??
            [...rows].sort((a, b) => b.totalReplies - a.totalReplies)[0]!;

        const aliasUids = [...groupUids.get(primaryUid)!].filter(
            (uid) => uid !== representative.profile.id,
        );

        collapsed.push({
            ...representative,
            totalReplies: rows.reduce((sum, row) => sum + row.totalReplies, 0),
            firstReplyAt: extremeDate(rows.map((r) => r.firstReplyAt), 'min'),
            lastReplyDate: extremeDate(rows.map((r) => r.lastReplyDate), 'max'),
            // A merged identity often carries the phone the primary lacks (that
            // is half the point of merging an atproto account with a caller).
            phoneNumber: representative.phoneNumber ?? rows.find((r) => r.phoneNumber)?.phoneNumber,
            aliasUids,
        });
    }
    return collapsed;
}

/**
 * Walk `uid` up the alias chain to the primary nobody has merged away.
 *
 * Exported because a client that has just merged needs the same answer to know
 * which row it is now looking at — and because building the chain uses it to
 * reject an edge that would close a loop.
 */
export function resolvePrimary(uid: string, aliasToPrimary: Map<string, string>): string {
    const seen = new Set<string>([uid]);
    let current = uid;
    for (;;) {
        const next = aliasToPrimary.get(current);
        // The `seen` guard is belt-and-braces: cycle-forming edges are refused
        // at build time, so a populated map has none. It stays because this is
        // exported and a caller can hand it any map.
        if (next == null || seen.has(next)) return current;
        seen.add(next);
        current = next;
    }
}

/** `Date.parse`, with unparseable input sorting to the bottom rather than poisoning the comparison. */
function timestampOf(iso: string): number {
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : 0;
}

/**
 * The earliest/latest of a set of ISO dates, returned as the original string.
 *
 * Compared numerically rather than lexicographically: both fields are written
 * as ISO-8601 UTC today (where the two orders agree), but a `+01:00` offset
 * from any future writer would silently sort wrong.
 */
function extremeDate(dates: readonly string[], pick: 'min' | 'max'): string {
    let best = dates[0] ?? '';
    let bestMs = timestampOf(best);
    for (const date of dates.slice(1)) {
        const ms = timestampOf(date);
        if (pick === 'max' ? ms > bestMs : ms < bestMs) {
            best = date;
            bestMs = ms;
        }
    }
    return best;
}

/**
 * Where a person's atproto account opens: their profile on bsky.app, by handle
 * when there is one and by DID otherwise. bsky.app resolves both, and is the
 * client most people have; it is a link out, not a claim that the account is
 * hosted by Bluesky.
 */
export function atprotoProfileUrl(identity: { handle?: string | null; did: string }): string {
    return `https://bsky.app/profile/${encodeURIComponent(identity.handle || identity.did)}`;
}
