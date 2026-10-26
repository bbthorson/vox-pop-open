import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate, sqlNumber } from '../../../lib/sql-rows.js';
import type { OwnerBackfillPlan } from '../../../lib/reply-followups-backfill.js';

/**
 * The database half of `lib/reply-followups-backfill.ts`. Used only by
 * `scripts/backfill-reply-followups.ts`.
 *
 * `diffOwnerBackfill` reads what is stored and reports what the plan would
 * change; `applyOwnerBackfill` writes it. The script prints the first in a dry
 * run and runs both for real, so a dry run shows exactly what `APPLY=1` does.
 *
 * Every write is **raise-only or fill-only**: a count takes the larger of the
 * stored and the recounted value, a first timestamp the earlier, a last
 * timestamp the later, and a reply's root or AI status is written only where it
 * is still NULL. That makes the backfill safe against live traffic (a reply that
 * lands mid-run is counted by `reply-creation.ts` and is not undone here) and
 * safe to run twice. It also means it never corrects a count *downward* — a post
 * deleted upstream stays counted — which is deliberate: lowering is the one
 * direction where a stale read could destroy a correct value.
 */

export interface OwnerBackfillDiff {
    /** Repliers with no `people` row at all — the ones missing from Relationships. */
    missingPeople: string[];
    /** Repliers whose row exists but undercounts, or has the wrong first/last date. */
    stalePeople: string[];
    /** Prompts whose `reply_count` reads low (or has no row). */
    lowPrompts: { rootPostId: string; stored: number; counted: number }[];
    /** Replies with no root link. */
    missingRoots: string[];
    /** Replies never marked for scoring — the sweep cannot see them. */
    unmarked: string[];
}

export async function diffOwnerBackfill(plan: OwnerBackfillPlan): Promise<OwnerBackfillDiff> {
    const sql = getSql();
    const diff: OwnerBackfillDiff = {
        missingPeople: [],
        stalePeople: [],
        lowPrompts: [],
        missingRoots: [],
        unmarked: [],
    };

    const peopleRows = parseRows(
        z.object({ person_uid: z.string(), total_replies: sqlNumber, first_reply_at: sqlDate, last_reply_at: sqlDate }),
        await sql`
            SELECT person_uid, total_replies, first_reply_at, last_reply_at
            FROM people WHERE owner_uid = ${plan.ownerUid}
        `,
    );
    const stored = new Map(peopleRows.map((r) => [r.person_uid, r]));
    for (const p of plan.people) {
        const row = stored.get(p.personUid);
        if (!row) diff.missingPeople.push(p.personUid);
        else if (
            row.total_replies < p.totalReplies ||
            row.first_reply_at.getTime() > p.firstReplyAt.getTime() ||
            row.last_reply_at.getTime() < p.lastReplyAt.getTime()
        ) {
            diff.stalePeople.push(p.personUid);
        }
    }

    const promptIds = plan.prompts.map((p) => p.rootPostId);
    const promptRows = parseRows(
        z.object({ post_id: z.string(), reply_count: sqlNumber }),
        await sql`
            SELECT post_id, reply_count FROM prompt_app_state WHERE post_id = ANY(${promptIds}::text[])
        `,
    );
    const storedCounts = new Map(promptRows.map((r) => [r.post_id, r.reply_count]));
    for (const p of plan.prompts) {
        const count = storedCounts.get(p.rootPostId) ?? 0;
        if (count < p.replyCount) diff.lowPrompts.push({ rootPostId: p.rootPostId, stored: count, counted: p.replyCount });
    }

    const replyIds = plan.replies.map((r) => r.postId);
    const replyRows = parseRows(
        z.object({ post_id: z.string(), root_post_id: z.string().nullable(), ai_status: z.string().nullable() }),
        await sql`
            SELECT post_id, root_post_id, ai_status FROM reply_enrichments WHERE post_id = ANY(${replyIds}::text[])
        `,
    );
    const storedReplies = new Map(replyRows.map((r) => [r.post_id, r]));
    for (const r of plan.replies) {
        const row = storedReplies.get(r.postId);
        if (!row?.root_post_id) diff.missingRoots.push(r.postId);
        if (!row?.ai_status) diff.unmarked.push(r.postId);
    }

    return diff;
}

export async function applyOwnerBackfill(plan: OwnerBackfillPlan): Promise<void> {
    const sql = getSql();

    for (const p of plan.people) {
        await sql`
            INSERT INTO people (owner_uid, person_uid, total_replies, first_reply_at, last_reply_at)
            VALUES (${plan.ownerUid}, ${p.personUid}, ${p.totalReplies}, ${p.firstReplyAt}, ${p.lastReplyAt})
            ON CONFLICT (owner_uid, person_uid) DO UPDATE
                SET total_replies  = GREATEST(people.total_replies, EXCLUDED.total_replies),
                    first_reply_at = LEAST(people.first_reply_at, EXCLUDED.first_reply_at),
                    last_reply_at  = GREATEST(people.last_reply_at, EXCLUDED.last_reply_at)
        `;
    }

    for (const p of plan.prompts) {
        // `GREATEST` ignores NULL in Postgres, so a row with no `last_reply_at`
        // takes the recounted one.
        await sql`
            INSERT INTO prompt_app_state (post_id, reply_count, last_reply_at)
            VALUES (${p.rootPostId}, ${p.replyCount}, ${p.lastReplyAt})
            ON CONFLICT (post_id) DO UPDATE
                SET reply_count   = GREATEST(prompt_app_state.reply_count, EXCLUDED.reply_count),
                    last_reply_at = GREATEST(prompt_app_state.last_reply_at, EXCLUDED.last_reply_at),
                    updated_at    = now()
                WHERE prompt_app_state.reply_count < EXCLUDED.reply_count
                   OR prompt_app_state.last_reply_at IS DISTINCT FROM
                      GREATEST(prompt_app_state.last_reply_at, EXCLUDED.last_reply_at)
        `;
    }

    // Root link and pending mark, one statement per reply. `ai_status IS NULL`
    // is the "never marked" case: any status at all — pending, complete, gated,
    // an error — means the pipeline already knows this reply and is left alone.
    // `ai_attempted_at` is seeded with the mark because the sweep orders by it.
    for (const r of plan.replies) {
        await sql`
            INSERT INTO reply_enrichments (post_id, root_post_id, ai_status, ai_attempted_at)
            VALUES (${r.postId}, ${r.rootPostId}, 'pending', now())
            ON CONFLICT (post_id) DO UPDATE
                SET root_post_id    = COALESCE(reply_enrichments.root_post_id, EXCLUDED.root_post_id),
                    ai_status       = COALESCE(reply_enrichments.ai_status, EXCLUDED.ai_status),
                    ai_attempted_at = CASE WHEN reply_enrichments.ai_status IS NULL
                                           THEN EXCLUDED.ai_attempted_at
                                           ELSE reply_enrichments.ai_attempted_at END,
                    updated_at      = now()
                WHERE reply_enrichments.root_post_id IS NULL
                   OR reply_enrichments.ai_status IS NULL
        `;
    }
}
