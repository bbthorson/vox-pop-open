import { z } from 'zod';

/**
 * Handles that would shadow a literal route under `/api/v1/users/*`. A user who
 * claimed `me` would, depending on registration order, hide either their own
 * profile lookup or the public `/users/:handle` read behind it.
 */
export const RESERVED_HANDLES = new Set(['me', 'handle', 'handles', 'switch-org', 'badges']);

/**
 * The one definition of a valid Vox Pop handle.
 *
 * Two paths claim handles and they used to disagree:
 *
 *   - `POST /users/me/handle` — the user picks one, validated by this schema.
 *   - `system/atproto/signin` — one is *derived* from a Bluesky handle, which
 *     re-implemented length/charset/case by hand and never consulted
 *     RESERVED_HANDLES at all.
 *
 * The derived path enforced the mechanical rules correctly by accident, but a
 * Bluesky user at `handle.bsky.social`, `handles.*` or `badges.*` derived a
 * reserved name unchanged and auto-claimed what the front door rejects with a
 * 400. (`me` and `switch-org` were unreachable — the sub-3-char pad turns `me`
 * into `me0`, and `-` is sanitized to `_` — which is exactly the kind of
 * accident that makes a second copy of a rule look like it works.)
 *
 * Both paths now go through here, so adding a reserved name covers both.
 */
export const HandleValueSchema = z
    .string()
    .min(3)
    .max(20)
    .toLowerCase()
    .regex(/^[a-z0-9_]+$/, 'Handle must be alphanumeric')
    .refine((h) => !RESERVED_HANDLES.has(h), { message: 'Handle is reserved' });

/**
 * Predicate form, for callers that *filter* generated candidates rather than
 * reject caller input.
 *
 * Note this reports on the value as given: the schema lowercases as a
 * transform, so `isValidHandle('BRAD')` is true while the canonical handle is
 * `brad`. Callers that filter should normalize first (the atproto derive path
 * already lowercases before it gets here) or read the parsed output.
 */
export function isValidHandle(handle: string): boolean {
    return HandleValueSchema.safeParse(handle).success;
}
