import { z } from 'zod';
import { ProfileViewSchema } from 'shared/types/views';
import type { ProfileView } from 'shared/types/views';
import { getSql } from '../../../lib/neon.js';
import { sqlDate, sqlNumber } from '../../../lib/sql-rows.js';
import { openPii } from '../../../lib/pii-crypto.js';
import { logger } from '../../../lib/logger.js';

/**
 * The user-profile read surface.
 *
 * Five reads, and between them they answer every "who is this?" the BFF asks:
 * a uid, a batch of uids, a handle, a linked DID, and the sitemap's handle
 * enumeration.
 *
 * ## What the row mapper does NOT emit
 *
 * `domain`, the `tier_*` provenance cluster, `status` and `deactivated_at` sit
 * on the `users` row and never reach a caller. This builds the view explicitly
 * instead of spreading a row, so that omission is visible rather than
 * incidental. Adding one of those
 * fields to a response is a deliberate edit here, not a side effect of a column
 * appearing in a `SELECT *` — which is also why the column list is written out
 * at each query rather than shared through a constant.
 *
 * ## NULL is not always `null`
 *
 * `ProfileViewSchema` is inconsistent about it, and the inconsistency is load
 * bearing rather than sloppy. `displayName`, `bio`, `avatarUrl` and `website`
 * are `.nullable()` because the settings form stores `null` when it clears
 * them — a distinction the wire has to keep, and one that already
 * broke dashboard rendering once when transport-layer validation started
 * enforcing it. `email`, `isVerified`, `showBlueskyPublicly` and `lastSeenAt` are
 * `.optional()` and **not** nullable, so a Postgres NULL has to arrive as
 * `undefined` or the parse fails. `nullToUndefined` marks each of those.
 *
 * ## The legacy `username` fallback is gone
 *
 * `getUserProfileByHandle` had a four-step chain, and step three queried a
 * `users.username` field left over from before `handles` existed. Not one of the
 * thirteen live documents carries it (surveyed 2026-08-17). Reproducing it would
 * mean adding a column for a field that exists nowhere and then querying it on
 * every handle miss — migrating an intention rather than data. The other three
 * steps are unchanged, including the order.
 */

/**
 * One `users` row, as Postgres hands it back — a Zod schema, because the SQL
 * result is an unchecked cast until something parses it. `tier` stays a plain
 * string here (no CHECK constraint on the column); `ProfileViewSchema` is what
 * rejects an unrecognised one.
 */
const UserRowSchema = z.object({
    uid: z.string(),
    handle: z.string().nullable(),
    display_name: z.string().nullable(),
    bio: z.string().nullable(),
    avatar_url: z.string().nullable(),
    website: z.string().nullable(),
    usage_intent: z.string().nullable(),
    links: z.array(z.object({ label: z.string(), url: z.string() })).nullable(),
    email_ciphertext: z.string().nullable(),
    phone_ciphertext: z.string().nullable(),
    bluesky_handle: z.string().nullable(),
    bluesky_did: z.string().nullable(),
    show_bluesky_publicly: z.boolean().nullable(),
    is_verified: z.boolean().nullable(),
    stats_followers: sqlNumber,
    stats_following: sqlNumber,
    stats_prompts: sqlNumber,
    tier: z.string(),
    new_replier_count: sqlNumber,
    unread_reply_count: sqlNumber,
    last_seen_at: sqlDate.nullable(),
    created_at: sqlDate,
});
type UserRow = z.infer<typeof UserRowSchema>;

/** Parse raw SQL rows; a row that does not match the schema is a bug, so throw. */
function parseUserRows(rows: unknown): UserRow[] {
    return z.array(UserRowSchema).parse(rows);
}

/** `.optional()`-but-not-`.nullable()` fields reject `null`. See the header. */
function nullToUndefined<T>(value: T | null): T | undefined {
    return value === null ? undefined : value;
}

/**
 * Build the `ProfileView` a row describes, then validate it.
 *
 * The validation is not ceremony even though this constructs the object it is
 * about to check: `ProfileViewSchema` applies defaults (`tier`, the badge
 * counts) and coerces `createdAt` through `TimestampSchema`, so the parsed value
 * is what callers should get rather than the literal below.
 */
async function rowToProfile(row: UserRow): Promise<ProfileView> {
    // Decrypted here, once per row, because `ProfileView` carries both to the
    // tiers allowed to see them (self, and the owner's view of a handle-less
    // replier via `toReplierForOwner`). The ciphertext is bound to this uid.
    const [email, phoneNumber] = await Promise.all([
        openPii('users.email', row.uid, row.email_ciphertext),
        openPii('users.phone', row.uid, row.phone_ciphertext),
    ]);
    const candidate = {
        id: row.uid,
        handle: row.handle,
        displayName: row.display_name,
        bio: row.bio,
        avatarUrl: row.avatar_url,
        website: row.website,
        usageIntent: row.usage_intent,
        links: nullToUndefined(row.links),
        email: nullToUndefined(email),
        phoneNumber,
        // Both halves or neither. `removeBlueskyIdentity` nulls the pair, so a
        // disconnected account looks like one that never connected, rather than
        // leaving a `{did: null}` shape every read path has to defend against.
        bluesky:
            row.bluesky_did && row.bluesky_handle
                ? { handle: row.bluesky_handle, did: row.bluesky_did }
                : undefined,
        showBlueskyPublicly: nullToUndefined(row.show_bluesky_publicly),
        isVerified: nullToUndefined(row.is_verified),
        stats: {
            followers: row.stats_followers,
            following: row.stats_following,
            prompts: row.stats_prompts,
        },
        tier: row.tier,
        lastSeenAt: nullToUndefined(row.last_seen_at),
        unreadReplyCount: row.unread_reply_count,
        newReplierCount: row.new_replier_count,
        createdAt: row.created_at,
    };

    const result = ProfileViewSchema.safeParse(candidate);
    if (result.success) return result.data;

    // Fail closed. The row is already column-typed, so the realistic failure is
    // a value the DDL permits and the schema does not (an unrecognised `tier`).
    // Serving a loose, unvalidated shape would let such a row bypass every gate
    // that trusts a parsed `ProfileView`; a loud error is the safer failure.
    logger.error(
        { uid: row.uid, issues: result.error.issues },
        '[pg/user-profile-read] schema validation failed',
    );
    throw new Error(`users row ${row.uid} does not match ProfileViewSchema`);
}

/** Load a single user profile by UID, or null if missing / deactivated. */
export async function loadUserProfile(uid: string): Promise<ProfileView | null> {
    if (!uid || !uid.trim()) return null;
    const rows = parseUserRows(await getSql()`
        SELECT uid, handle, display_name, bio, avatar_url, website, usage_intent, links,
               email_ciphertext, phone_ciphertext, bluesky_handle, bluesky_did, show_bluesky_publicly,
               is_verified, stats_followers, stats_following, stats_prompts, tier,
               new_replier_count, unread_reply_count, last_seen_at, created_at
        FROM users
        WHERE uid = ${uid} AND status <> 'deactivated'
    `);
    return rows[0] ? rowToProfile(rows[0]) : null;
}

/**
 * Batched profile load for the composed reply reads — one round trip regardless
 * of page size (never hydrate in a loop), same posture as `getPromptAppStates`.
 *
 * One `= ANY(…)` query, unchunked. Missing / deactivated uids are absent from the returned map; blank ids
 * and duplicates are dropped before the fetch.
 */
export async function loadUserProfiles(uids: string[]): Promise<Map<string, ProfileView>> {
    const result = new Map<string, ProfileView>();
    if (uids.length === 0) return result;

    const uniqueIds = Array.from(new Set(uids.filter((id) => id && id.trim())));
    if (uniqueIds.length === 0) return result;

    const rows = parseUserRows(await getSql()`
        SELECT uid, handle, display_name, bio, avatar_url, website, usage_intent, links,
               email_ciphertext, phone_ciphertext, bluesky_handle, bluesky_did, show_bluesky_publicly,
               is_verified, stats_followers, stats_following, stats_prompts, tier,
               new_replier_count, unread_reply_count, last_seen_at, created_at
        FROM users
        WHERE uid = ANY(${uniqueIds}::text[]) AND status <> 'deactivated'
    `);
    const profiles = await Promise.all(rows.map(rowToProfile));
    for (const profile of profiles) result.set(profile.id, profile);
    return result;
}

/**
 * Resolve a handle string to a full `ProfileView`, or null.
 *
 * The fallback chain, minus the dead `username` step (see the header):
 *   1. `handles` (lowercased) → uid → profile. The source of truth.
 *   2. legacy `users.handle` match, for rows written before `handles` existed.
 *   3. treat the input as a raw uid — case-preserved, NOT lowercased, because
 *      uids are case-sensitive.
 *
 * There is no slash guard: a parameterized `WHERE handle = $1` treats a
 * slash-bearing handle as simply a handle nobody holds, so the query is
 * incapable of the alternative rather than relying on a check.
 *
 * Step 2 excludes the empty string explicitly. Eight of the thirteen live users
 * store `handle = ''` as the unonboarded marker, and `''` cannot reach here
 * (a blank input returns above) — but a future caller passing whitespace that
 * trims to nothing must not resolve to whichever unonboarded user sorts first.
 */
export async function getUserProfileByHandle(handle: string): Promise<ProfileView | null> {
    const trimmedInput = handle ? handle.trim() : '';
    if (!trimmedInput) return null;
    const sanitized = trimmedInput.toLowerCase();

    const sql = getSql();

    const owner = z
        .array(z.object({ uid: z.string() }))
        .parse(await sql`SELECT uid FROM handles WHERE handle = ${sanitized}`);
    if (owner[0]?.uid) return loadUserProfile(owner[0].uid);

    const byHandle = parseUserRows(await sql`
        SELECT uid, handle, display_name, bio, avatar_url, website, usage_intent, links,
               email_ciphertext, phone_ciphertext, bluesky_handle, bluesky_did, show_bluesky_publicly,
               is_verified, stats_followers, stats_following, stats_prompts, tier,
               new_replier_count, unread_reply_count, last_seen_at, created_at
        FROM users
        WHERE handle = ${sanitized} AND handle <> '' AND status <> 'deactivated'
        LIMIT 1
    `);
    if (byHandle[0]) return rowToProfile(byHandle[0]);

    return loadUserProfile(trimmedInput);
}

/**
 * The user's linked AT Protocol DID, or null when they have never completed the
 * OAuth ceremony.
 *
 * Feeds `X-Antiphony-Acting-Actor-Did`, which Antiphony stamps as `authorDid` on
 * created posts. Call it through `actingIdentity()` (`lib/acting-identity.ts`)
 * rather than directly — that helper carries the rule about which paths may
 * assert a DID at all.
 *
 * **Reads the column, not the view — do not route this through
 * `loadUserProfile()`.** `toPublicProfile` strips `bluesky` from the projection
 * when `showBlueskyPublicly` is false. That flag governs *profile display*: a
 * creator who keeps their Bluesky link off their public profile still authored
 * the post as that DID. Going through the view would silently drop the DID for
 * exactly those users — a wrong `authorDid` with no error anywhere.
 *
 * Deactivated rows are NOT excluded here, unlike every read above. A deactivated
 * account cannot reach a write path to begin with, and authorship of an
 * already-created record is not a function of current account status.
 */
export async function getLinkedDid(uid: string): Promise<string | null> {
    if (!uid || !uid.trim()) return null;
    const rows = z
        .array(z.object({ bluesky_did: z.string().nullable() }))
        .parse(await getSql()`SELECT bluesky_did FROM users WHERE uid = ${uid}`);
    const did = rows[0]?.bluesky_did;
    return typeof did === 'string' && did.length > 0 ? did : null;
}

/**
 * Every public handle — sitemap enumeration.
 *
 * One column off one index.
 */
export async function listAllHandles(): Promise<string[]> {
    const rows = z
        .array(z.object({ handle: z.string() }))
        .parse(await getSql()`SELECT handle FROM handles ORDER BY handle`);
    return rows.map((r) => r.handle);
}
