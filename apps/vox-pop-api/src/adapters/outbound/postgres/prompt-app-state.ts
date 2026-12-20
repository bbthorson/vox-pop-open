import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate, sqlNumber } from '../../../lib/sql-rows.js';
import type {
    PromptAppState,
    PromptBlueskyPostState,
    PromptStatus,
    ReachKind,
} from '../../../lib/ports/prompt-app-state.js';

/**
 * Vox Pop app-enrichment for prompts, keyed by Antiphony post id — Postgres
 * `prompt_app_state`. The Postgres half of
 * `adapters/outbound/firebase/prompt-app-state.ts`.
 *
 * Why `status` and `replyCount` are app state rather than protocol state is
 * argued in the Firebase binding's header and has not changed: an archived post
 * is still a perfectly valid published record, and "archived" means *this app*
 * stops surfacing it.
 */

/** The columns every read selects, in one place so the row mapper cannot fall behind. */
const StateRowSchema = z.object({
    post_id: z.string(),
    reply_count: sqlNumber,
    last_reply_at: sqlDate.nullable(),
    status: z.string(),
    view_count: sqlNumber.nullable(),
    listen_count: sqlNumber.nullable(),
    moderation_hidden_at: sqlDate.nullable(),
    unlisted_at: sqlDate.nullable(),
    bluesky_post_uri: z.string().nullable(),
    bluesky_post_cid: z.string().nullable(),
    bluesky_reply_uri: z.string().nullable(),
    bluesky_reply_cid: z.string().nullable(),
    bluesky_post_did: z.string().nullable(),
    bluesky_posted_at: sqlDate.nullable(),
    bluesky_show_replies: z.boolean(),
});
type StateRow = z.infer<typeof StateRowSchema>;

function rowToState(row: StateRow): PromptAppState {
    const blueskyPost: PromptBlueskyPostState | undefined =
        row.bluesky_post_uri &&
        row.bluesky_post_cid &&
        row.bluesky_reply_uri &&
        row.bluesky_reply_cid &&
        row.bluesky_post_did &&
        row.bluesky_posted_at
            ? {
                  postUri: row.bluesky_post_uri,
                  postCid: row.bluesky_post_cid,
                  replyUri: row.bluesky_reply_uri,
                  replyCid: row.bluesky_reply_cid,
                  did: row.bluesky_post_did,
                  postedAt: row.bluesky_posted_at.toISOString(),
                  showReplies: row.bluesky_show_replies,
              }
            : undefined;
    return {
        replyCount: row.reply_count,
        // `timestamptz` arrives as a `Date` from the driver; `NULL` as `null`,
        // which the port spells as `undefined`.
        lastReplyAt: row.last_reply_at ?? undefined,
        // Anything other than the one non-default value reads as `live`. A row
        // written by a future version with a status we don't know must not make
        // a prompt vanish from its owner's list — which is also why the DDL puts
        // no CHECK constraint on the column.
        status: row.status === 'archived' ? 'archived' : 'live',
        // `NULL` stays `undefined` rather than collapsing to 0 — see the port,
        // and the migration that explains why the columns are nullable.
        viewCount: row.view_count ?? undefined,
        listenCount: row.listen_count ?? undefined,
        // Only ever `true` or absent, so the many callers that build a state by
        // hand (and every test fixture) keep meaning "not hidden".
        ...(row.moderation_hidden_at ? { moderationHidden: true } : {}),
        // Same convention: present only when the owner unlisted the prompt.
        ...(row.unlisted_at ? { unlisted: true } : {}),
        ...(blueskyPost ? { blueskyPost } : {}),
    };
}

/**
 * Batched lookup for a list view — one round trip regardless of page size
 * (never hydrate in a loop).
 *
 * Firestore needed `db.getAll(...refs)` for this. Postgres needs `= ANY(…)`,
 * which is the same round-trip count and rather less machinery: no document
 * references to construct, and the deduplication below is now belt-and-braces
 * rather than load-bearing, since a repeated id in an `ANY` set is free.
 * It is kept because the caller may still pass duplicates and shipping a
 * larger parameter than necessary has no upside.
 *
 * Prompts with no state yet are simply absent from the returned map; callers
 * default to `{ replyCount: 0 }`.
 */
export async function getPromptAppStates(postIds: string[]): Promise<Map<string, PromptAppState>> {
    const result = new Map<string, PromptAppState>();
    if (postIds.length === 0) return result;

    const uniqueIds = Array.from(new Set(postIds));
    // The `::text[]` cast is explicit rather than inferred. Postgres would work
    // the type out from `post_id` on its own, but the cast is the difference
    // between "correct" and "correct as long as every driver serializes an
    // array parameter the way the test harness does".
    const rows = parseRows(StateRowSchema, await getSql()`
        SELECT post_id, reply_count, last_reply_at, status, view_count, listen_count,
               moderation_hidden_at, unlisted_at,
               bluesky_post_uri, bluesky_post_cid, bluesky_reply_uri, bluesky_reply_cid,
               bluesky_post_did, bluesky_posted_at, bluesky_show_replies
        FROM prompt_app_state
        WHERE post_id = ANY(${uniqueIds}::text[])
    `);

    for (const row of rows) {
        result.set(row.post_id, rowToState(row));
    }
    return result;
}

export async function getPromptAppState(postId: string): Promise<PromptAppState> {
    const states = await getPromptAppStates([postId]);
    // No row means nothing has happened to this prompt at all. `replyCount` is
    // genuinely 0; the reach counters are genuinely unknown, so they stay absent.
    return states.get(postId) ?? { replyCount: 0, status: 'live' };
}

/**
 * Archive or re-activate a prompt.
 *
 * An upsert because the row may not exist yet (a prompt with no replies has no
 * app-state row) and, when it does, it carries the reply counter this write
 * must not clobber — the Postgres spelling of the Firestore `merge: true` that
 * was there for exactly the same two reasons.
 *
 * Ownership is the CALLER's job — see `checkPromptOwnership`. This layer takes
 * a post id and does what it's told.
 */
export async function setPromptStatus(postId: string, status: PromptStatus): Promise<void> {
    await getSql()`
        INSERT INTO prompt_app_state (post_id, status)
        VALUES (${postId}, ${status})
        ON CONFLICT (post_id) DO UPDATE
            SET status     = EXCLUDED.status,
                updated_at = now()
    `;
}

/**
 * {@link setPromptStatus} for many prompts in one statement.
 *
 * Written for account deactivation, which archives everything a creator owns
 * at once (`specs/drafts/partner-readiness.md` § 0.4); one round trip rather
 * than one per prompt. Same upsert, same caller-checks-ownership rule.
 */
export async function setPromptStatuses(postIds: string[], status: PromptStatus): Promise<void> {
    const uniqueIds = [...new Set(postIds)];
    if (uniqueIds.length === 0) return;
    await getSql()`
        INSERT INTO prompt_app_state (post_id, status)
        SELECT id, ${status} FROM unnest(${uniqueIds}::text[]) AS t(id)
        ON CONFLICT (post_id) DO UPDATE
            SET status     = EXCLUDED.status,
                updated_at = now()
    `;
}

/**
 * Keep a prompt off its owner's public profile, or put it back (migration
 * 0022). The prompt stays readable by anyone with its link; only the public
 * list leaves it out.
 *
 * An upsert for the same reason `setPromptStatus` is one, touching only
 * `unlisted_at`. Re-unlisting keeps the original timestamp rather than moving
 * it, since nothing about the prompt changed. Ownership is the CALLER's job.
 */
export async function setPromptUnlisted(postId: string, unlisted: boolean): Promise<void> {
    if (unlisted) {
        await getSql()`
            INSERT INTO prompt_app_state (post_id, unlisted_at)
            VALUES (${postId}, now())
            ON CONFLICT (post_id) DO UPDATE
                SET unlisted_at = COALESCE(prompt_app_state.unlisted_at, now()),
                    updated_at  = now()
        `;
        return;
    }
    // No row means already listed; nothing to write.
    await getSql()`
        UPDATE prompt_app_state
            SET unlisted_at = NULL,
                updated_at  = now()
        WHERE post_id = ${postId}
    `;
}

/**
 * Hide a prompt from Vox Pop's public surfaces, or restore it — the operator
 * console's takedown (`specs/admin-dashboard.md` § 8, migration 0010).
 *
 * An upsert for the same reason `setPromptStatus` is one: a prompt with no
 * replies has no row yet. It touches only the moderation columns, so neither
 * the owner's `status` nor the counters move.
 *
 * Existence and kind are the CALLER's job: the admin route reads the post from
 * Antiphony first, so a row is never written for a post that is not a prompt.
 */
export async function setPromptModeration(
    postId: string,
    moderation: { hidden: true; reason: string; by: string } | { hidden: false },
): Promise<void> {
    if (moderation.hidden) {
        await getSql()`
            INSERT INTO prompt_app_state (post_id, moderation_hidden_at, moderation_reason, moderation_by)
            VALUES (${postId}, now(), ${moderation.reason}, ${moderation.by})
            ON CONFLICT (post_id) DO UPDATE
                SET moderation_hidden_at = now(),
                    moderation_reason    = EXCLUDED.moderation_reason,
                    moderation_by        = EXCLUDED.moderation_by,
                    updated_at           = now()
        `;
        return;
    }
    await getSql()`
        UPDATE prompt_app_state
            SET moderation_hidden_at = NULL,
                moderation_reason    = NULL,
                moderation_by        = NULL,
                updated_at           = now()
        WHERE post_id = ${postId}
    `;
}

/**
 * Record the creator's Bluesky two-post thread for a prompt (migration 0030,
 * `specs/future/bluesky-posting.md` § 2.4). Upsert because a prompt with no
 * replies yet may have no `prompt_app_state` row.
 */
export async function setPromptBlueskyPost(
    postId: string,
    post: {
        postUri: string;
        postCid: string;
        replyUri: string;
        replyCid: string;
        did: string;
        postedAt: string;
    },
): Promise<void> {
    await getSql()`
        INSERT INTO prompt_app_state (
            post_id,
            bluesky_post_uri,
            bluesky_post_cid,
            bluesky_reply_uri,
            bluesky_reply_cid,
            bluesky_post_did,
            bluesky_posted_at,
            bluesky_show_replies
        )
        VALUES (
            ${postId},
            ${post.postUri},
            ${post.postCid},
            ${post.replyUri},
            ${post.replyCid},
            ${post.did},
            ${post.postedAt}::timestamptz,
            true
        )
        ON CONFLICT (post_id) DO UPDATE
            SET bluesky_post_uri     = EXCLUDED.bluesky_post_uri,
                bluesky_post_cid     = EXCLUDED.bluesky_post_cid,
                bluesky_reply_uri    = EXCLUDED.bluesky_reply_uri,
                bluesky_reply_cid    = EXCLUDED.bluesky_reply_cid,
                bluesky_post_did     = EXCLUDED.bluesky_post_did,
                bluesky_posted_at    = EXCLUDED.bluesky_posted_at,
                bluesky_show_replies = true,
                updated_at           = now()
    `;
}

/** Toggle whether the public prompt page shows Bluesky replies. */
export async function setPromptBlueskyShowReplies(
    postId: string,
    showReplies: boolean,
): Promise<void> {
    await getSql()`
        UPDATE prompt_app_state
            SET bluesky_show_replies = ${showReplies},
                updated_at           = now()
        WHERE post_id = ${postId}
    `;
}

/** Clear the stored Bluesky post URIs/CIDs after removing the thread from Bluesky. */
export async function clearPromptBlueskyPost(postId: string): Promise<void> {
    await getSql()`
        UPDATE prompt_app_state
            SET bluesky_post_uri  = NULL,
                bluesky_post_cid  = NULL,
                bluesky_reply_uri = NULL,
                bluesky_reply_cid = NULL,
                bluesky_post_did  = NULL,
                bluesky_posted_at = NULL,
                updated_at        = now()
        WHERE post_id = ${postId}
    `;
}

/** One `prompt_app_state` row as the console lists it. */
interface PromptStateListRow {
    postId: string;
    replyCount: number;
    lastReplyAt: Date | null;
    status: PromptStatus;
    hiddenAt: Date | null;
    hiddenReason: string | null;
    hiddenBy: string | null;
    /**
     * Reach counters (migration 0008). Null means never counted, not zero.
     * Advisory, like every reach number: displayed to the operator, never
     * ranked or gated on (`specs/prompt-reach-analytics.md`).
     */
    viewCount: number | null;
    listenCount: number | null;
    /**
     * When anything last changed on the row: a reply, a view, a listen, an
     * owner archive, a takedown. It is what "Recently active" orders by, so the
     * console shows it beside a row that has no reply to explain its place.
     */
    updatedAt: Date;
}

/**
 * The console's Content lists: hidden prompts newest-hidden first, or the most
 * recently active prompts.
 *
 * "Recently active" is what this table can honestly answer. Rows are created
 * lazily (first reply, first view, first archive), so a prompt nobody has
 * touched is not here at all. The console says so; it is a lookup aid, and the
 * per-user prompt list (read from Antiphony) is the complete one.
 */
const ListRowSchema = z.object({
    post_id: z.string(),
    reply_count: sqlNumber,
    last_reply_at: sqlDate.nullable(),
    status: z.string(),
    moderation_hidden_at: sqlDate.nullable(),
    moderation_reason: z.string().nullable(),
    moderation_by: z.string().nullable(),
    view_count: sqlNumber.nullable(),
    listen_count: sqlNumber.nullable(),
    updated_at: sqlDate,
});
type ListRow = z.infer<typeof ListRowSchema>;

function toListRow(r: ListRow): PromptStateListRow {
    return {
        postId: r.post_id,
        replyCount: r.reply_count,
        lastReplyAt: r.last_reply_at,
        status: r.status === 'archived' ? 'archived' : 'live',
        hiddenAt: r.moderation_hidden_at,
        hiddenReason: r.moderation_reason,
        hiddenBy: r.moderation_by,
        viewCount: r.view_count,
        listenCount: r.listen_count,
        updatedAt: r.updated_at,
    };
}

/** One prompt's row for the console, or null when nothing has happened to it yet. */
export async function getPromptStateRow(postId: string): Promise<PromptStateListRow | null> {
    const rows = parseRows(ListRowSchema, await getSql()`
        SELECT post_id, reply_count, last_reply_at, status,
               moderation_hidden_at, moderation_reason, moderation_by,
               view_count, listen_count, updated_at
        FROM prompt_app_state
        WHERE post_id = ${postId}
    `);
    return rows[0] ? toListRow(rows[0]) : null;
}

export async function listPromptStates(
    filter: 'hidden' | 'recent',
    limit: number,
): Promise<PromptStateListRow[]> {
    const sql = getSql();
    const rows = parseRows(
        ListRowSchema,
        filter === 'hidden'
            ? await sql`
                SELECT post_id, reply_count, last_reply_at, status,
                       moderation_hidden_at, moderation_reason, moderation_by,
                       view_count, listen_count, updated_at
                FROM prompt_app_state
                WHERE moderation_hidden_at IS NOT NULL
                ORDER BY moderation_hidden_at DESC
                LIMIT ${limit}
            `
            : await sql`
                SELECT post_id, reply_count, last_reply_at, status,
                       moderation_hidden_at, moderation_reason, moderation_by,
                       view_count, listen_count, updated_at
                FROM prompt_app_state
                ORDER BY COALESCE(last_reply_at, updated_at) DESC
                LIMIT ${limit}
            `,
    );
    return rows.map(toListRow);
}

/**
 * Called best-effort from `reply-creation.ts` after a successful write —
 * increments the THREAD ROOT prompt's count regardless of reply depth (a
 * reply-to-a-reply still counts toward the original prompt's engagement,
 * matching the legacy `PromptView.replyCount` semantics).
 *
 * `prompt_app_state.reply_count + 1` inside `DO UPDATE` is § 6's "`increment` →
 * `SET n = n + $1`", and it is atomic for the same reason Firestore's
 * `FieldValue.increment` was: the read and the write are one statement, so two
 * concurrent replies cannot both read 4 and both write 5. Note the qualified
 * `prompt_app_state.reply_count` — bare `reply_count` in a `DO UPDATE` set-list
 * is ambiguous with the excluded row and Postgres rejects it, which is a
 * helpful accident.
 *
 * ## The counter counts forward from 2026-07-03, and only forward
 *
 * It was introduced (dc696f7e, F2) with no backfill, so any prompt whose thread
 * predates that date is short by however many replies it had already received.
 * That — not the swallowed error in `reply-creation.ts` — is what made
 * `3miadskrlc2n3` read 9 against a thread of 10. Repair is
 * `scripts/fix-reply-count.ts`; the reasoning, and why there is deliberately no
 * scheduled reconcile, is in `docs/tech-debt.md` § Recorded decisions.
 *
 * The caller catches and swallows a failure here so a reply is never lost to a
 * counter, which does mean a transient failure would drift the count permanently.
 * That has not been observed. Don't diagnose a discrepancy as drift without
 * first checking the reply's age against the date above.
 */
export async function incrementPromptReplyCount(rootPostId: string): Promise<void> {
    await getSql()`
        INSERT INTO prompt_app_state (post_id, reply_count, last_reply_at)
        VALUES (${rootPostId}, 1, now())
        ON CONFLICT (post_id) DO UPDATE
            SET reply_count   = prompt_app_state.reply_count + 1,
                last_reply_at = now(),
                updated_at    = now()
    `;
}

/**
 * Record one reach event against a prompt that ALREADY has an app-state row.
 * Returns whether such a row existed — `false` means "nothing recorded, ask
 * someone whether this post is real", which is what `startPromptReach` is for.
 *
 * `specs/prompt-reach-analytics.md` § 5.2 and § 8. The split into
 * bump-then-start is a defence, not an optimisation: the caller is the public
 * `POST /api/v1/reach` beacon, unauthenticated by construction (responders have
 * no account), so `postId` is an attacker-controlled string. A plain upsert
 * would let anyone create unbounded rows in this table keyed by anything they
 * liked. Splitting it means the *insert* path can be gated on the post actually
 * existing, while the overwhelmingly common path — every view after the first —
 * stays a single UPDATE with no upstream call.
 *
 * The increment is atomic for the same reason `incrementPromptReplyCount` is:
 * read and write are one statement, so two concurrent viewers cannot both read
 * 41 and both write 42.
 *
 * ## `COALESCE`, because the column is nullable
 *
 * `reply_count` is `NOT NULL DEFAULT 0` and can say `n + 1` outright. These
 * columns are nullable on purpose (the migration argues why), and `NULL + 1` is
 * `NULL` — a counter that silently never leaves zero. `COALESCE(…, 0) + 1` also
 * makes the first reach event on a row created by a *reply* start at 1 rather
 * than staying null forever.
 */
export async function bumpPromptReach(postId: string, kind: ReachKind): Promise<boolean> {
    // The column is an identifier, not a value, so it cannot be bound — and
    // interpolating it would hand a caller-supplied string to the SQL builder.
    // `ReachKind` is a closed union, so these two branches are exhaustive.
    const rows =
        kind === 'listen'
            ? await getSql()`
                UPDATE prompt_app_state
                    SET listen_count = COALESCE(listen_count, 0) + 1,
                        updated_at   = now()
                WHERE post_id = ${postId}
                RETURNING 1
            `
            : await getSql()`
                UPDATE prompt_app_state
                    SET view_count = COALESCE(view_count, 0) + 1,
                        updated_at = now()
                WHERE post_id = ${postId}
                RETURNING 1
            `;
    return rows.length > 0;
}

/**
 * Create the app-state row for a prompt's first-ever reach event.
 *
 * Only call this once the post is known to exist — see `bumpPromptReach` for
 * why that ordering is the whole point. Still an upsert rather than a bare
 * INSERT, because two first views can race: the loser's `ON CONFLICT` increments
 * to 2 instead of raising, so neither event is lost.
 */
export async function startPromptReach(postId: string, kind: ReachKind): Promise<void> {
    if (kind === 'listen') {
        await getSql()`
            INSERT INTO prompt_app_state (post_id, listen_count)
            VALUES (${postId}, 1)
            ON CONFLICT (post_id) DO UPDATE
                SET listen_count = COALESCE(prompt_app_state.listen_count, 0) + 1,
                    updated_at   = now()
        `;
        return;
    }

    await getSql()`
        INSERT INTO prompt_app_state (post_id, view_count)
        VALUES (${postId}, 1)
        ON CONFLICT (post_id) DO UPDATE
            SET view_count = COALESCE(prompt_app_state.view_count, 0) + 1,
                updated_at = now()
    `;
}
