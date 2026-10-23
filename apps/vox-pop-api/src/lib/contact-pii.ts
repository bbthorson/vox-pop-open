import { toProfileViewBasic, type ProfileView, type ReplierForOwner } from 'shared/types/views';

/**
 * What the prompt owner may see of a replier.
 *
 * Decided 2026-10-15 (`specs/drafts/relationship-prompt-depth.md` §6): when a
 * replier has a handle, the owner must not receive that replier's phone number
 * or email, because the pairing turns "a caller" into "this named public
 * person's cell number". Enforced server-side, in this one place, so every read
 * that hands a replier to the owner goes through one check instead of
 * remembering its own. The server still stores the values (telephony and
 * voicemail need them); this is an exposure rule, not a deletion.
 *
 * It also resolves the retroactive case: a number-only contact that later gains
 * a handle loses the number on the next read, with nothing to record.
 */

/**
 * Does this profile have a public handle?
 *
 * Truthiness, not `!== undefined`: a caller-ID identity is minted by
 * `ensureUserForPhone` with `handle: ''`, and an empty string is not a handle.
 * Matches `replierLabel` (`lib/reply-download.ts`).
 */
export function hasPublicHandle(profile: Pick<ProfileView, 'handle'>): boolean {
    return Boolean(profile.handle);
}

/**
 * Project a hydrated profile to the owner's view of a replier: the public
 * profile (`toProfileViewBasic`, which also honours the Bluesky opt-in) plus
 * `phoneNumber` / `email` only when there is no handle. Absent keys, not blanked
 * values. Everything else on the full profile (last seen, badge counters,
 * onboarding answer, tier and its provenance) is dropped by omission.
 */
export function toReplierForOwner(profile: ProfileView): ReplierForOwner {
    const basic = toProfileViewBasic(profile);
    if (hasPublicHandle(profile)) return basic;
    return {
        ...basic,
        ...(profile.phoneNumber ? { phoneNumber: profile.phoneNumber } : {}),
        ...(profile.email ? { email: profile.email } : {}),
    };
}
