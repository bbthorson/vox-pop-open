import { ProfileViewSchema } from 'shared/types/views';
import type { ProfileView } from 'shared/types/views';
import { getSql } from '../../../lib/neon.js';
import { logger } from '../../../lib/logger.js';

/**
 * The user-profile read surface — the Postgres half of
 * `adapters/outbound/firebase/user-profile-read.ts`.
 *
 * Five reads, and between them they answer every "who is this?" the BFF asks:
 * a uid, a batch of uids, a handle, a linked DID, and the sitemap's handle
 * enumeration.
 *
 * ## What the row mapper does NOT emit, and why that is the faithful choice
 *
 * The Firestore version parsed `{...userData, id}` through `ProfileViewSchema`,
 * and Zod strips unknown keys — so `domain`, the `tier_*` provenance cluster,
 * `status` and `deactivated_at` never reached a caller even though they sat on
 * the document. This builds the view explicitly instead of spreading a row, so
 * that omission is now visible rather than incidental. Adding one of those
 * fields to a response is a deliberate edit here, not a side effect of a column
 * appearing in a `SELECT *` — which is also why the column list is written out
 * at each query rather than shared through a constant.
 *
 * ## NULL is not always `null`
 *
 * `ProfileViewSchema` is inconsistent about it, and the inconsistency is load
 * bearing rather than sloppy. `displayName`, `bio`, `avatarUrl` and `website`
 * are `.nullable()` because Firestore genuinely stores `null` when the settings
 * form clears them — a distinction the wire has to keep, and one that already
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

/** One `users` row, as Postgres hands it back. */
interface UserRow {
    uid: string;
    handle: string | null;
    display_name: string | null;
    bio: string | null;
    avatar_url: string | null;
    website: string | null;
    usage_intent: string | null;
    links: { label: string; url: string }[] | null;
    email: string | null;
    phone_number: string | null;
    bluesky_handle: string | null;
    bluesky_did: string | null;
    show_bluesky_publicly: boolean | null;
    is_verified: boolean | null;
    stats_followers: number;
    stats_following: number;
    stats_prompts: number;
    tier: string;
    new_replier_count: number;
    unread_reply_count: number;
    last_seen_at: Date | null;
    created_at: Date;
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
function rowToProfile(row: UserRow): ProfileView {
    const candidate = {
        id: row.uid,
        handle: row.handle,
        displayName: row.display_name,
        bio: row.bio,
        avatarUrl: row.avatar_url,
        website: row.website,
        usageIntent: row.usage_intent,
        links: nullToUndefined(row.links),
        email: nullToUndefined(row.email),
        phoneNumber: row.phone_number,
        // Both halves or neither. `removeBlueskyIdentity` nulls the pair, which
        // is the structural version of Firestore's `FieldValue.delete()`: a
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

    // Kept from the Firestore version, and it is a narrower net here: the row is
    // already column-typed, so the only realistic failure is a value the DDL
    // permits and the schema does not — an unrecognised `tier`, say. Dropping
    // the member from an org list over that would be worse than serving a loose
    // shape, which is the same judgement the Firestore side made about legacy
    // documents.
    logger.error(
        { uid: row.uid, issues: result.error.issues },
        '[pg/user-profile-read] schema validation failed; falling back to loose shape',
    );
    return candidate as unknown as ProfileView;
}

/** Load a single user profile by UID, or null if missing / deactivated. */
export async function loadUserProfile(uid: string): Promise<ProfileView | null> {
    if (!uid || !uid.trim()) return null;
    const rows = (await getSql()`
        SELECT uid, handle, display_name, bio, avatar_url, website, usage_intent, links,
               email, phone_number, bluesky_handle, bluesky_did, show_bluesky_publicly,
               is_verified, stats_followers, stats_following, stats_prompts, tier,
               new_replier_count, unread_reply_count, last_seen_at, created_at
        FROM users
        WHERE uid = ${uid} AND status <> 'deactivated'
    `) as UserRow[];
    return rows[0] ? rowToProfile(rows[0]) : null;
}

/**
 * Batched profile load for the composed reply reads — one round trip regardless
 * of page size (never hydrate in a loop), same posture as `getPromptAppStates`.
 *
 * `= ANY(…)` rather than Firestore's `getAll(...refs)`, which means the
 * thousand-reference chunking the Firebase binding needed simply does not
 * appear. Missing / deactivated uids are absent from the returned map; blank ids
 * and duplicates are dropped before the fetch.
 */
export async function loadUserProfiles(uids: string[]): Promise<Map<string, ProfileView>> {
    const result = new Map<string, ProfileView>();
    if (uids.length === 0) return result;

    const uniqueIds = Array.from(new Set(uids.filter((id) => id && id.trim())));
    if (uniqueIds.length === 0) return result;

    const rows = (await getSql()`
        SELECT uid, handle, display_name, bio, avatar_url, website, usage_intent, links,
               email, phone_number, bluesky_handle, bluesky_did, show_bluesky_publicly,
               is_verified, stats_followers, stats_following, stats_prompts, tier,
               new_replier_count, unread_reply_count, last_seen_at, created_at
        FROM users
        WHERE uid = ANY(${uniqueIds}::text[]) AND status <> 'deactivated'
    `) as UserRow[];
    for (const row of rows) result.set(row.uid, rowToProfile(row));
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
 * The slash guard the Firestore version needed is gone with the store that
 * needed it: a handle containing `/` would have been read as a nested document
 * path by `.doc(...)`. A parameterized `WHERE handle = $1` has no such reading,
 * so a slash-bearing handle is now simply a handle nobody holds — the same
 * answer, arrived at by the query being incapable of the alternative rather than
 * by remembering to check.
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

    const owner = (await sql`SELECT uid FROM handles WHERE handle = ${sanitized}`) as {
        uid: string;
    }[];
    if (owner[0]?.uid) return loadUserProfile(owner[0].uid);

    const byHandle = (await sql`
        SELECT uid, handle, display_name, bio, avatar_url, website, usage_intent, links,
               email, phone_number, bluesky_handle, bluesky_did, show_bluesky_publicly,
               is_verified, stats_followers, stats_following, stats_prompts, tier,
               new_replier_count, unread_reply_count, last_seen_at, created_at
        FROM users
        WHERE handle = ${sanitized} AND handle <> '' AND status <> 'deactivated'
        LIMIT 1
    `) as UserRow[];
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
    const rows = (await getSql()`
        SELECT bluesky_did FROM users WHERE uid = ${uid}
    `) as { bluesky_did: string | null }[];
    const did = rows[0]?.bluesky_did;
    return typeof did === 'string' && did.length > 0 ? did : null;
}

/**
 * Every public handle — sitemap enumeration.
 *
 * The Firestore version used `.listDocuments()` to fetch references without
 * reading bodies, because a body read per handle was the cost model there. One
 * column off one index is cheaper still, and needs no such note.
 */
export async function listAllHandles(): Promise<string[]> {
    const rows = (await getSql()`SELECT handle FROM handles ORDER BY handle`) as {
        handle: string;
    }[];
    return rows.map((r) => r.handle);
}
