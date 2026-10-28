import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlNumber } from '../../../lib/sql-rows.js';

/**
 * The Postgres half of erasure (`specs/drafts/partner-readiness.md` § 2.4):
 * the Vox Pop rows that hang off a post Antiphony has deleted, and the rows
 * keyed to an erased user.
 *
 * Every function here is a set of idempotent deletes. Neither caller can hold
 * a transaction across its Antiphony calls, so the guarantee is the one the
 * erasure job relies on instead: running any of these twice does nothing the
 * first run didn't, and a run interrupted halfway is finished by the next.
 * Each statement stands alone for the same reason; a failure between two of
 * them leaves nothing a re-run can't remove.
 */

/**
 * Remove the app state of posts Antiphony has deleted, prompts and replies
 * alike. Ids are opaque post ids; an id with no rows is a no-op.
 *
 * - `reply_enrichments`: the prompt owner's notes, triage and read state, and
 *   the AI scores, for each reply. A prompt id also removes the rows of every
 *   reply grouped under it (`root_post_id`), which is what detaches a kept
 *   reply from an erased prompt and covers a reply whose delete response was
 *   lost.
 * - `prompt_app_state`: a prompt's status, counters and moderation flag.
 * - `voicemail_extensions`: a keypad code routing callers to the prompt.
 * - `user_app_state.default_prompt_id`: cleared, not deleted, since the row
 *   holds other settings.
 * - `pending_uploads`: anonymous embed recordings staged against the prompt.
 *   Their staged bytes expire with the row's TTL sweep.
 */
export async function deletePostAppState(postIds: readonly string[]): Promise<void> {
    if (postIds.length === 0) return;
    const ids = [...new Set(postIds)];
    const sql = getSql();
    await sql`
        DELETE FROM reply_enrichments
        WHERE post_id = ANY(${ids}::text[]) OR root_post_id = ANY(${ids}::text[])
    `;
    await sql`DELETE FROM prompt_app_state WHERE post_id = ANY(${ids}::text[])`;
    await sql`DELETE FROM voicemail_extensions WHERE post_id = ANY(${ids}::text[])`;
    await sql`
        UPDATE user_app_state SET default_prompt_id = NULL, updated_at = now()
        WHERE default_prompt_id = ANY(${ids}::text[])
    `;
    await sql`DELETE FROM pending_uploads WHERE parent_post_id = ANY(${ids}::text[])`;
}

/**
 * Cut a kept reply's Vox Pop association with the prompt it answered
 * (decision 2). Antiphony keeps the reply's StrongRef to the deleted prompt,
 * and that cannot change; what Vox Pop holds about the reply as part of that
 * prompt's inbox is the erased creator's, so it goes: the enrichment row
 * (their notes, triage, scores). The listener's own account and replies are
 * untouched.
 */
export async function detachKeptReplies(replyIds: readonly string[]): Promise<void> {
    if (replyIds.length === 0) return;
    await getSql()`DELETE FROM reply_enrichments WHERE post_id = ANY(${[...new Set(replyIds)]}::text[])`;
}

/**
 * Undo the two counters a reply added when it was created
 * (`reply-creation.ts`): the prompt's `reply_count`, and the replier's row in
 * the prompt owner's People list, removed when it reaches zero. Called only
 * for a delete that actually removed the reply, never on a repeat, so a retry
 * cannot count it twice.
 */
export async function forgetReplyCounters(input: {
    rootPostId: string;
    ownerUid?: string;
    replierUid: string;
}): Promise<void> {
    const sql = getSql();
    await sql`
        UPDATE prompt_app_state
        SET reply_count = GREATEST(reply_count - 1, 0), updated_at = now()
        WHERE post_id = ${input.rootPostId}
    `;
    if (!input.ownerUid || input.ownerUid === input.replierUid) return;
    await sql`
        UPDATE people SET total_replies = total_replies - 1
        WHERE owner_uid = ${input.ownerUid} AND person_uid = ${input.replierUid}
    `;
    await sql`
        DELETE FROM people
        WHERE owner_uid = ${input.ownerUid} AND person_uid = ${input.replierUid} AND total_replies <= 0
    `;
}

/** What `deleteUserRows` removed, by table, as counts only: the audit record keeps no rows. */
export type UserRowCounts = Record<string, number>;

const CountSchema = z.object({ n: sqlNumber });

/**
 * Remove every row keyed to an erased user, finishing with the `users` row.
 *
 * Deleting `users` cascades to every table with a foreign key to it (0005,
 * 0012–0014): SIP credentials, app state, connectors, screening rules,
 * voicemail extensions, the user's CRM (`people`, `person_enrichments` as the
 * viewer), refresh tokens, handoff codes, org memberships, API keys, push
 * tokens and push receipts. The statements before it are the rows that point
 * at the user without a foreign key:
 *
 * - the user as someone else's contact: `people.person_uid` and
 *   `person_enrichments.target_uid` in other creators' CRMs;
 * - the user's handle reservation;
 * - organizations they own (cascading to members and invites) and invites they
 *   sent. Orgs are a container nothing is scoped by yet
 *   (`specs/organizations.md`), so an owned org has no other content;
 * - idempotency records, and the atproto OAuth session stored under their DID.
 *
 * Kept deliberately: `admin_audit` (an operator record that names an opaque
 * uid and no content) and `rate_limits` (counters that expire on their own).
 */
export async function deleteUserRows(uid: string, did: string | null): Promise<UserRowCounts> {
    const sql = getSql();
    const counts: UserRowCounts = {};
    const counted = async (table: string, rows: Promise<Record<string, unknown>[]>) => {
        const [row] = parseRows(CountSchema, await rows);
        counts[table] = row?.n ?? 0;
    };

    await counted('people.as_contact', sql`
        WITH d AS (DELETE FROM people WHERE person_uid = ${uid} RETURNING 1) SELECT count(*)::int AS n FROM d
    `);
    await counted('person_enrichments.as_contact', sql`
        WITH d AS (DELETE FROM person_enrichments WHERE target_uid = ${uid} RETURNING 1)
        SELECT count(*)::int AS n FROM d
    `);
    await counted('handles', sql`
        WITH d AS (DELETE FROM handles WHERE uid = ${uid} RETURNING 1) SELECT count(*)::int AS n FROM d
    `);
    await counted('organization_invites', sql`
        WITH d AS (DELETE FROM organization_invites WHERE invited_by = ${uid} RETURNING 1)
        SELECT count(*)::int AS n FROM d
    `);
    await counted('organizations', sql`
        WITH d AS (DELETE FROM organizations WHERE owner_id = ${uid} RETURNING 1) SELECT count(*)::int AS n FROM d
    `);
    await counted('idempotency_keys', sql`
        WITH d AS (DELETE FROM idempotency_keys WHERE uid = ${uid} RETURNING 1) SELECT count(*)::int AS n FROM d
    `);
    if (did) {
        await counted('atproto_oauth_sessions', sql`
            WITH d AS (DELETE FROM atproto_oauth_sessions WHERE key = ${did} RETURNING 1)
            SELECT count(*)::int AS n FROM d
        `);
    }
    await counted('users', sql`
        WITH d AS (DELETE FROM users WHERE uid = ${uid} RETURNING 1) SELECT count(*)::int AS n FROM d
    `);
    return counts;
}

/**
 * What the job needs from the user row before it is gone: their AT Protocol
 * DID, to drop the OAuth session stored under it. Null when there is no such
 * user, which on a re-run means the rows were already removed.
 */
export async function readErasureSubject(uid: string): Promise<{ did: string | null } | null> {
    const [row] = parseRows(
        z.object({ bluesky_did: z.string().nullable() }),
        await getSql()`SELECT bluesky_did FROM users WHERE uid = ${uid}`,
    );
    return row ? { did: row.bluesky_did } : null;
}
