import type { EnrichedReplier } from 'shared/types/views';

/** Shown when a person has no label of any kind — see {@link personLabel}. */
export const ANONYMOUS_PERSON_LABEL = 'Anonymous';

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
 */
export function personLabel(person: EnrichedReplier): string {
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
export function personLabelOrEmpty(person: EnrichedReplier): string {
    return person.viewerDisplayName || person.profile.displayName || person.profile.handle || '';
}
