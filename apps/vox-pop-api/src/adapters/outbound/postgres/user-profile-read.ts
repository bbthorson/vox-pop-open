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
 * a uid, a batch of uids, a public URL's handle or DID, a linked DID, and the
 * sitemap's handle enumeration.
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
 * enforcing it. `isVerified`, `showBlueskyPublicly` and `lastSeenAt` are
 * `.optional()` and **not** nullable, so a Postgres NULL has to arrive as
 * `undefined` or the parse fails. `nullToUndefined` marks each of those.
 *
 * ## Only atproto identities resolve publicly
 *
 * `getUserProfileByHandle` used to try the `handles` index, the `users.handle`
 * column and finally a raw uid. Since 2026-12-20 a public URL names an atproto
 * handle or DID, and that chain is gone; see the function for what is left.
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
    phone_ciphertext: z.string().nullable(),
    phone_verified: z.boolean().optional(),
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
 * The handle a profile goes by, and the one its public URLs carry.
 *
 * Since 2026-12-20 a public URL names an atproto identity
 * (specs/future/replier-atproto-identity.md § 7): the atproto handle when one
 * is linked and verified, else the DID. Every creator signs in with atproto,
 * so the Vox Pop handle derived at sign-in (`alice` from `alice.bsky.social`,
 * `alice_2` on a collision) was a second name for the same person, and it no
 * longer resolves publicly (see `getUserProfileByHandle`).
 *
 * An account with no atproto identity at all — a replier who answered by
 * phone — keeps whatever Vox Pop handle it has, as a label. It has no public
 * page.
 *
 * Lower-cased because atproto handles are case-insensitive and a URL wants one
 * spelling. A DID is left as it is: its method-specific part is not.
 */
function publicHandle(row: Pick<UserRow, 'handle' | 'bluesky_handle' | 'bluesky_did'>): string | null {
    if (row.bluesky_did && row.bluesky_handle) return row.bluesky_handle.toLowerCase();
    if (row.bluesky_did) return row.bluesky_did;
    return row.handle;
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
    // Decrypted here, once per row, because `ProfileView` carries it to the
    // tiers allowed to see it (self, and the owner's view of a handle-less
    // replier via `toReplierForOwner`). The ciphertext is bound to this uid.
    const phoneNumber = await openPii('users.phone', row.uid, row.phone_ciphertext);
    const candidate = {
        id: row.uid,
        handle: publicHandle(row),
        displayName: row.display_name,
        bio: row.bio,
        avatarUrl: row.avatar_url,
        website: row.website,
        usageIntent: row.usage_intent,
        links: nullToUndefined(row.links),
        phoneNumber,
        ...(row.phone_verified === false ? { phoneVerified: false } : {}),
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
               phone_ciphertext, phone_verified, bluesky_handle, bluesky_did, show_bluesky_publicly,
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
               phone_ciphertext, phone_verified, bluesky_handle, bluesky_did, show_bluesky_publicly,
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
 * Vox Pop handles that still resolve, each to the DID it now redirects to.
 *
 * Public URLs moved to atproto identities on 2026-12-20 and the Vox Pop
 * handle stopped resolving. When that happened only two accounts had posted
 * prompts: `voxpop.audio`, whose two handles were already the same, and
 * `bbthorson`, whose prompt links had been shared. This keeps those links
 * working and nothing else. Add to it only for a link known to be out in the
 * world; the general case is the DID link.
 */
const LEGACY_HANDLES: ReadonlyMap<string, string> = new Map([
    ['bbthorson', 'did:plc:txpgv6pdn4vr5rnbiv4uveo4'],
]);

/**
 * Resolve what a public URL names to a full `ProfileView`, or null.
 *
 * Takes, in this order:
 *   1. a DID (`did:plc:…`), the link that survives a handle change.
 *   2. a current atproto handle (`alice.bsky.social`). The most recently
 *      confirmed holder wins: a stored handle is only as fresh as its owner's
 *      last sign-in, so two rows can briefly share one after it changes hands.
 *   3. `atproto_handle_aliases`: a handle the user used to have, so a handle
 *      change does not break their links. After step 2, so whoever holds a
 *      handle now always beats whoever held it before.
 *   4. one of the `LEGACY_HANDLES`.
 *
 * Nothing else resolves: not a Vox Pop handle, not a uid. An account with no
 * atproto identity has no public page (see `publicHandle`).
 *
 * There is no slash guard: a parameterized equality treats a slash-bearing
 * input as simply a handle nobody holds.
 */
export async function getUserProfileByHandle(handle: string): Promise<ProfileView | null> {
    const trimmedInput = handle ? handle.trim().replace(/^@/, '') : '';
    if (!trimmedInput) return null;
    const sanitized = trimmedInput.toLowerCase();

    const sql = getSql();
    const UidRows = z.array(z.object({ uid: z.string() }));

    const did = sanitized.startsWith('did:') ? trimmedInput : LEGACY_HANDLES.get(sanitized);
    if (did) {
        // DIDs are case-sensitive in their method-specific part, so match as given.
        const byDid = UidRows.parse(await sql`
            SELECT uid FROM users WHERE bluesky_did = ${did} AND status <> 'deactivated'
        `);
        return byDid[0]?.uid ? loadUserProfile(byDid[0].uid) : null;
    }

    // An atproto handle has a dot; nothing else this could name does.
    if (!sanitized.includes('.')) return null;

    const current = UidRows.parse(await sql`
        SELECT uid FROM users
        WHERE lower(bluesky_handle) = ${sanitized}
          AND bluesky_did IS NOT NULL
          AND status <> 'deactivated'
        ORDER BY updated_at DESC
        LIMIT 1
    `);
    if (current[0]?.uid) return loadUserProfile(current[0].uid);

    const former = UidRows.parse(await sql`
        SELECT uid FROM atproto_handle_aliases WHERE handle = ${sanitized}
    `);
    return former[0]?.uid ? loadUserProfile(former[0].uid) : null;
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
 * `loadUserProfile()`.** Authorship is a fact about the column. The view's
 * projection of `bluesky` is a display decision (it needs both the DID and a
 * verified handle, and once followed a display opt-in), and a write path must
 * not depend on one.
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
 * The URL each page lives at (see `publicHandle`): the atproto handle, or the
 * DID when the handle never verified, for every onboarded account with an
 * atproto identity; plus every org slug. A row in `handles` is what marks an
 * account as onboarded.
 */
export async function listAllHandles(): Promise<string[]> {
    const rows = z
        .array(z.object({ handle: z.string() }))
        .parse(await getSql()`
            SELECT DISTINCT
                CASE
                    WHEN h.uid = 'system' THEN h.handle
                    WHEN u.bluesky_handle IS NOT NULL THEN lower(u.bluesky_handle)
                    ELSE u.bluesky_did
                END AS handle
            FROM handles h
            LEFT JOIN users u
                   ON u.uid = h.uid
                  AND u.status <> 'deactivated'
                  AND u.bluesky_did IS NOT NULL
            WHERE h.uid = 'system' OR u.uid IS NOT NULL
            ORDER BY handle
        `);
    return rows.map((r) => r.handle);
}
