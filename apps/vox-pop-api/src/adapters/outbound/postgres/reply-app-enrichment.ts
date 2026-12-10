import { ReplyAppEnrichmentRecordSchema, type ReplyAppEnrichmentRecord } from 'shared/types/records';
import type {
    PipelineCountWindow,
    ReplyAppEnrichmentDependencies,
    ReplyAppEnrichmentUpdate,
    ReplyEnrichmentPipelineCounts,
} from '@vox-pop/hosted/ports/reply-app-enrichment-dependencies';
import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate, sqlNumber } from '../../../lib/sql-rows.js';
import { logger } from '../../../lib/logger.js';

/**
 * Postgres `ReplyAppEnrichmentDependencies` binding — the Postgres half of
 * `adapters/outbound/firebase/reply-app-enrichment-firebase.ts`.
 *
 * Firestore stored these at `enrichments/replies/items/{postId}`, keyed by
 * Antiphony post id; here they are rows in `reply_enrichments` keyed the same
 * way. One row per reply, because a reply has exactly one recipient — the
 * argument is in the Firebase binding's header and is unchanged by the move.
 *
 * Read validation keeps the same posture as everywhere else in this directory
 * (`connector-config-dependencies.ts`): a drifted row reads as *absent* and the
 * failure is logged, rather than throwing and taking a thread view down with it.
 */

/** The stored row. Every read selects exactly these columns. */
const EnrichmentRowSchema = z.object({
    post_id: z.string(),
    notes: z.string().nullable(),
    ai_status: z.string().nullable(),
    ai_error: z.string().nullable(),
    ai_attempted_at: sqlDate.nullable(),
    ai_summary: z.string().nullable(),
    ai_labels: z.array(z.string()).nullable(),
    transcription: z.string().nullable(),
    sentiment: z.string().nullable(),
    energy_level: z.string().nullable(),
    engagement_score: sqlNumber.nullable(),
    status: z.string().nullable(),
    read_at: sqlDate.nullable(),
});
type EnrichmentRow = z.infer<typeof EnrichmentRowSchema>;

/** The single row `countPipeline` selects. Every column is a non-null count. */
const PipelineCountRowSchema = z.object({
    pending: sqlNumber,
    stuck: sqlNumber,
    retrying: sqlNumber,
    scored_recently: sqlNumber,
    scored: sqlNumber,
    errors: sqlNumber,
    gated: sqlNumber,
    total: sqlNumber,
});

/**
 * Row → record, dropping NULLs rather than passing them through.
 *
 * Most of the record's fields are `.optional()` and not `.nullable()`, so a
 * literal `null` would fail validation and turn a perfectly good row into a
 * logged "drift" — the port's own vocabulary for absence is `undefined`. Only
 * `status` and `readAt` are nullable, and even for those `undefined` is the
 * honest reading of a NULL column.
 */
function rowToRecord(row: EnrichmentRow): unknown {
    return {
        id: row.post_id,
        notes: row.notes ?? undefined,
        aiStatus: row.ai_status ?? undefined,
        aiError: row.ai_error ?? undefined,
        aiAttemptedAt: row.ai_attempted_at ?? undefined,
        aiSummary: row.ai_summary ?? undefined,
        aiLabels: row.ai_labels ?? undefined,
        transcription: row.transcription ?? undefined,
        sentiment: row.sentiment ?? undefined,
        energyLevel: row.energy_level ?? undefined,
        engagementScore: row.engagement_score ?? undefined,
        status: row.status ?? undefined,
        readAt: row.read_at ?? undefined,
    };
}

/** Validate a row into a record. Null on drift, logged — never thrown. */
function parseRow(raw: unknown): ReplyAppEnrichmentRecord | null {
    const rowParse = EnrichmentRowSchema.safeParse(raw);
    if (!rowParse.success) {
        logger.error(
            { err: rowParse.error },
            '[bff/reply-app-enrichment] row failed column validation (drift) — treating as absent',
        );
        return null;
    }
    const row = rowParse.data;
    const parsed = ReplyAppEnrichmentRecordSchema.safeParse(rowToRecord(row));
    if (!parsed.success) {
        logger.error(
            { err: parsed.error, postId: row.post_id },
            '[bff/reply-app-enrichment] row failed schema validation (drift) — treating as absent',
        );
        return null;
    }
    return parsed.data;
}

/**
 * The batched read, as a free function rather than a method.
 *
 * `getEnrichment` delegates to it, and doing that through `this` would make the
 * binding break the moment a caller destructured a method off it — which the
 * delegating wrapper in `lib/ports/bindings.ts` does not do, but is exactly the
 * kind of thing that is true until it isn't.
 */
async function fetchEnrichments(postIds: string[]): Promise<Map<string, ReplyAppEnrichmentRecord>> {
    const result = new Map<string, ReplyAppEnrichmentRecord>();
    if (postIds.length === 0) return result;

    const uniqueIds = Array.from(new Set(postIds.filter((id) => id && id.trim())));
    if (uniqueIds.length === 0) return result;

    const rows: unknown[] = await getSql()`
        SELECT post_id, notes, ai_status, ai_error, ai_attempted_at, ai_summary,
               ai_labels, transcription, sentiment, energy_level, engagement_score,
               status, read_at
        FROM reply_enrichments
        WHERE post_id = ANY(${uniqueIds}::text[])
    `;

    for (const raw of rows) {
        const record = parseRow(raw);
        // The record's `id` is the row's `post_id`.
        if (record) result.set(record.id, record);
    }
    return result;
}

export const postgresReplyAppEnrichmentDependencies: ReplyAppEnrichmentDependencies = {
    async getEnrichment(postId: string): Promise<ReplyAppEnrichmentRecord | null> {
        if (!postId || !postId.trim()) return null;
        const found = await fetchEnrichments([postId]);
        return found.get(postId) ?? null;
    },

    /**
     * Batched read for a thread view — one round trip regardless of page size.
     *
     * This is § 6's named Wave 2 change: Firestore needed `db.getAll(...refs)`,
     * which meant constructing a DocumentReference per id and holding the
     * collection handle to do it. Postgres needs `= ANY(…)`. Same round-trip
     * count, no machinery, and the dedupe in `fetchEnrichments` stops being
     * load-bearing — a repeated id inside an `ANY` set costs nothing, where a
     * repeated ref in a `getAll` fetched the same document twice. It is kept
     * because the caller may still pass duplicates and shipping a larger
     * parameter than necessary has no upside.
     *
     * The `::text[]` cast is explicit for the reason `prompt-app-state.ts`
     * gives: Postgres could infer it from `post_id`, but the cast is the
     * difference between correct and correct-as-long-as-the-driver-serializes-
     * arrays-the-way-the-harness-does.
     */
    getEnrichments(postIds: string[]): Promise<Map<string, ReplyAppEnrichmentRecord>> {
        return fetchEnrichments(postIds);
    },

    /**
     * Merge-write a partial update, upserting.
     *
     * ## The three-state update, and what Postgres removes from it
     *
     * The port's contract is that omitting a field leaves it alone, setting it
     * overwrites, and `null` *clears* it. The Firebase binding needed a sentinel
     * for the third case — `FieldValue.delete()` — because a document
     * distinguishes a stored null from an absent key, and a literal null left
     * dead keys behind that a future `orderBy` would match.
     *
     * A NULL column is absence, so the sentinel is gone: clearing is just
     * writing NULL. What survives is the harder half, telling *omitted* from
     * *explicitly null*, and that is the same `jsonb`-patch technique
     * `connector-config-dependencies.updateConfig` uses and for the same
     * reasons — column names cannot be parameterized, building a SET clause is
     * the string concatenation `lib/neon.ts` warns against, and
     * `COALESCE($n, column)` cannot tell the two apart at all.
     *
     * So the patch travels as one `jsonb` parameter. `JSON.stringify` drops
     * `undefined` and keeps explicit `null`, which is exactly the distinction;
     * `?` (jsonb has-key) then answers "was this provided" per column, and the
     * value itself comes from `EXCLUDED` — already computed once by the SELECT
     * that feeds the insert. One static statement, no built SQL, and a column
     * absent from the list below cannot be written at all: `post_id` and
     * `created_at` are immutable by omission rather than by convention.
     */
    async setEnrichment(postId: string, update: ReplyAppEnrichmentUpdate): Promise<void> {
        // Guard an empty id like the read paths do, and skip an empty patch
        // rather than writing a row of NULLs for it.
        if (!postId || !postId.trim()) return;
        if (Object.keys(update).length === 0) return;

        await getSql()`
            WITH p AS (SELECT ${JSON.stringify(update)}::jsonb AS patch)
            INSERT INTO reply_enrichments (
                post_id, notes, ai_status, ai_error, ai_attempted_at, ai_summary,
                ai_labels, transcription, sentiment, energy_level, engagement_score,
                status, read_at
            )
            SELECT ${postId},
                   patch ->> 'notes',
                   patch ->> 'aiStatus',
                   patch ->> 'aiError',
                   (patch ->> 'aiAttemptedAt')::timestamptz,
                   patch ->> 'aiSummary',
                   -- Guarded on the json type rather than on presence:
                   -- jsonb_array_elements_text errors on a scalar, so an
                   -- aiLabels:null that the port's types do not admit but a
                   -- caller could still construct would otherwise be a 500
                   -- instead of a no-op.
                   CASE WHEN jsonb_typeof(patch -> 'aiLabels') = 'array'
                        THEN ARRAY(SELECT jsonb_array_elements_text(patch -> 'aiLabels'))
                        ELSE NULL END,
                   patch ->> 'transcription',
                   patch ->> 'sentiment',
                   patch ->> 'energyLevel',
                   (patch ->> 'engagementScore')::double precision,
                   patch ->> 'status',
                   (patch ->> 'readAt')::timestamptz
            FROM p
            ON CONFLICT (post_id) DO UPDATE SET
                notes            = CASE WHEN (SELECT patch FROM p) ? 'notes'            THEN EXCLUDED.notes            ELSE reply_enrichments.notes            END,
                ai_status        = CASE WHEN (SELECT patch FROM p) ? 'aiStatus'         THEN EXCLUDED.ai_status        ELSE reply_enrichments.ai_status        END,
                ai_error         = CASE WHEN (SELECT patch FROM p) ? 'aiError'          THEN EXCLUDED.ai_error         ELSE reply_enrichments.ai_error         END,
                ai_attempted_at  = CASE WHEN (SELECT patch FROM p) ? 'aiAttemptedAt'    THEN EXCLUDED.ai_attempted_at  ELSE reply_enrichments.ai_attempted_at  END,
                ai_summary       = CASE WHEN (SELECT patch FROM p) ? 'aiSummary'        THEN EXCLUDED.ai_summary       ELSE reply_enrichments.ai_summary       END,
                ai_labels        = CASE WHEN (SELECT patch FROM p) ? 'aiLabels'         THEN EXCLUDED.ai_labels        ELSE reply_enrichments.ai_labels        END,
                transcription    = CASE WHEN (SELECT patch FROM p) ? 'transcription'    THEN EXCLUDED.transcription    ELSE reply_enrichments.transcription    END,
                sentiment        = CASE WHEN (SELECT patch FROM p) ? 'sentiment'        THEN EXCLUDED.sentiment        ELSE reply_enrichments.sentiment        END,
                energy_level     = CASE WHEN (SELECT patch FROM p) ? 'energyLevel'      THEN EXCLUDED.energy_level     ELSE reply_enrichments.energy_level     END,
                engagement_score = CASE WHEN (SELECT patch FROM p) ? 'engagementScore'  THEN EXCLUDED.engagement_score ELSE reply_enrichments.engagement_score END,
                status           = CASE WHEN (SELECT patch FROM p) ? 'status'           THEN EXCLUDED.status           ELSE reply_enrichments.status           END,
                read_at          = CASE WHEN (SELECT patch FROM p) ? 'readAt'           THEN EXCLUDED.read_at          ELSE reply_enrichments.read_at          END,
                updated_at       = now()
        `;
    },

    /**
     * The reconciliation sweep's work queue: up to `limit` rows with the given
     * `aiStatus`, least-recently-attempted first.
     *
     * ## `NULLS FIRST` is a bug fix, not a formality
     *
     * The ordering is the port's stated contract — "docs never attempted
     * sorting first" — and Firestore could not honour it. `orderBy` on a field
     * *excludes documents that lack it*, so a reply written before
     * `aiAttemptedAt` existed was invisible to this sweep permanently. The
     * Firebase binding says so in its own comment, and `enqueueReplyEnrichment`
     * seeds the field at creation specifically to keep new rows out of that
     * hole.
     *
     * Postgres has no such rule. NULL sorts, `NULLS FIRST` puts never-attempted
     * rows at the front of the queue where the contract says they belong, and
     * the seeding write becomes belt-and-braces. The matching index in
     * `migrations/0002` declares the same ordering so this is an index scan
     * rather than a sort.
     *
     * A drifted row is skipped rather than failing the sweep — one bad record
     * must not stop the queue.
     */
    async listByAiStatus(
        aiStatus: NonNullable<ReplyAppEnrichmentRecord['aiStatus']>,
        limit: number,
    ): Promise<ReplyAppEnrichmentRecord[]> {
        if (limit <= 0) return [];

        const rows: unknown[] = await getSql()`
            SELECT post_id, notes, ai_status, ai_error, ai_attempted_at, ai_summary,
                   ai_labels, transcription, sentiment, energy_level, engagement_score,
                   status, read_at
            FROM reply_enrichments
            WHERE ai_status = ${aiStatus}
            ORDER BY ai_attempted_at ASC NULLS FIRST
            LIMIT ${limit}
        `;

        return rows.map(parseRow).filter((r): r is ReplyAppEnrichmentRecord => r !== null);
    },

    async countPipeline(window: PipelineCountWindow): Promise<ReplyEnrichmentPipelineCounts> {
        // One statement with FILTER clauses rather than seven round trips: the
        // planner scans `reply_enrichments` once and produces every counter
        // from that scan, the unfiltered `total` included.
        //
        // `::int` because Postgres `count()` is bigint, which the driver hands
        // back as a string — silently turning every tile into `"0"` and
        // rendering as such rather than failing.
        const [row] = parseRows(PipelineCountRowSchema, await getSql()`
            SELECT
                count(*) FILTER (WHERE ai_status = 'pending')::int AS pending,
                count(*) FILTER (
                    WHERE ai_status = 'pending' AND ai_attempted_at < ${window.stuckBefore}
                )::int AS stuck,
                count(*) FILTER (
                    WHERE ai_status = 'pending' AND ai_error IS NOT NULL
                )::int AS retrying,
                count(*) FILTER (
                    WHERE ai_status = 'complete' AND ai_attempted_at >= ${window.scoredSince}
                )::int AS scored_recently,
                count(*) FILTER (WHERE ai_status = 'complete')::int AS scored,
                count(*) FILTER (WHERE ai_status = 'error')::int AS errors,
                count(*) FILTER (WHERE ai_status = 'gated')::int AS gated,
                count(*)::int AS total
            FROM reply_enrichments
        `);

        // An aggregate with no GROUP BY always returns exactly one row, even
        // over an empty table. The guard is for the impossible case rather than
        // an expected one — better a zeroed band than a crashed console.
        if (!row) return { pending: 0, stuck: 0, retrying: 0, scoredRecently: 0, scored: 0, errors: 0, gated: 0, total: 0 };

        return {
            pending: row.pending,
            stuck: row.stuck,
            retrying: row.retrying,
            scoredRecently: row.scored_recently,
            scored: row.scored,
            errors: row.errors,
            gated: row.gated,
            total: row.total,
        };
    },
};

// --- The prompt `analytics` rollup (F4) ------------------------------------
//
// Free functions rather than port methods, the same way `prompt-app-state.ts`
// is: the hosted `ReplyAppEnrichmentService` is a per-reply seam, and this is a
// per-PROMPT aggregate that only the BFF's prompt reads consume. Migration 0011
// argues why it is a query on read rather than counters bumped on write.

/**
 * Record which prompt (thread root) a reply belongs to.
 *
 * An upsert, because `reply-creation.ts` calls it best-effort beside
 * `enqueueReplyEnrichment`, which is not awaited — either write may land first.
 * It touches only `root_post_id`, so it can never clobber the enrichment the
 * other write is seeding.
 */
export async function setReplyRootPostId(postId: string, rootPostId: string): Promise<void> {
    if (!postId.trim() || !rootPostId.trim()) return;
    await getSql()`
        INSERT INTO reply_enrichments (post_id, root_post_id)
        VALUES (${postId}, ${rootPostId})
        ON CONFLICT (post_id) DO UPDATE
            SET root_post_id = EXCLUDED.root_post_id,
                updated_at   = now()
    `;
}

/** One prompt's aggregate over its scored replies. */
export interface PromptEnrichmentRollup {
    /** Mean `engagement_score` of `complete` replies; `null` when none are scored. */
    avgEngagementScore: number | null;
    sentimentBreakdown: { positive: number; neutral: number; negative: number };
    /** Replies whose enrichment finished (`ai_status = 'complete'`). */
    scored: number;
    /** Replies still waiting on a transcript or a scorer (`'pending'`). */
    pending: number;
    /** Replies skipped because the prompt's owner is not on Creator Pro (`'gated'`). */
    gated: number;
}

const RollupRowSchema = z.object({
    root_post_id: z.string(),
    avg_engagement: sqlNumber.nullable(),
    positive: sqlNumber,
    neutral: sqlNumber,
    negative: sqlNumber,
    scored: sqlNumber,
    pending: sqlNumber,
    gated: sqlNumber,
});

/**
 * The rollup for a page of prompts — one grouped query, never one per prompt.
 *
 * Every reply with a root counts, including ones the owner archived in the
 * inbox: archiving is triage ("done with it"), not a statement that the reply
 * did not happen. The sentiment values are the stored enum (`Positive` |
 * `Neutral` | `Negative`); anything else is ignored rather than miscounted.
 *
 * Prompts with no rows are absent from the map. `::int` because `count()` is
 * bigint and the driver returns bigint as a string; `::float8` for the same
 * reason on `avg()`, which returns numeric.
 */
export async function getPromptEnrichmentRollups(
    rootPostIds: string[],
): Promise<Map<string, PromptEnrichmentRollup>> {
    const result = new Map<string, PromptEnrichmentRollup>();
    const uniqueIds = Array.from(new Set(rootPostIds.filter((id) => id && id.trim())));
    if (uniqueIds.length === 0) return result;

    const rows = parseRows(RollupRowSchema, await getSql()`
        SELECT
            root_post_id,
            (avg(engagement_score) FILTER (
                WHERE ai_status = 'complete' AND engagement_score IS NOT NULL
            ))::float8 AS avg_engagement,
            count(*) FILTER (WHERE ai_status = 'complete' AND sentiment = 'Positive')::int AS positive,
            count(*) FILTER (WHERE ai_status = 'complete' AND sentiment = 'Neutral')::int  AS neutral,
            count(*) FILTER (WHERE ai_status = 'complete' AND sentiment = 'Negative')::int AS negative,
            count(*) FILTER (WHERE ai_status = 'complete')::int AS scored,
            count(*) FILTER (WHERE ai_status = 'pending')::int  AS pending,
            count(*) FILTER (WHERE ai_status = 'gated')::int    AS gated
        FROM reply_enrichments
        WHERE root_post_id = ANY(${uniqueIds}::text[])
        GROUP BY root_post_id
    `);

    for (const row of rows) {
        result.set(row.root_post_id, {
            avgEngagementScore: row.avg_engagement,
            sentimentBreakdown: { positive: row.positive, neutral: row.neutral, negative: row.negative },
            scored: row.scored,
            pending: row.pending,
            gated: row.gated,
        });
    }
    return result;
}

/**
 * Rows that predate migration 0011 and have no root yet — the backfill's work
 * list. Ordered by `post_id` so a resumed run continues where it left off.
 */
export async function listReplyIdsMissingRoot(limit: number, after?: string): Promise<string[]> {
    if (limit <= 0) return [];
    const rows = parseRows(z.object({ post_id: z.string() }), await getSql()`
        SELECT post_id FROM reply_enrichments
        WHERE root_post_id IS NULL
          AND post_id > ${after ?? ''}
        ORDER BY post_id
        LIMIT ${limit}
    `);
    return rows.map((r) => r.post_id);
}

const CreatedAtRowSchema = z.object({ created_at: sqlDate });

/**
 * When Vox Pop first recorded this reply, or null with no row.
 *
 * Read on its own rather than added to `ReplyAppEnrichmentRecord`, which is
 * lifted into client views: this is bookkeeping for one decision in
 * `lib/reply-enrichment.ts` — whether an Antiphony 404 can still be the
 * propagation lag of a just-created post, or means the post is not there.
 */
export async function readReplyEnrichmentCreatedAt(postId: string): Promise<Date | null> {
    const rows: unknown[] = await getSql()`
        SELECT created_at FROM reply_enrichments WHERE post_id = ${postId}
    `;
    const [row] = parseRows(CreatedAtRowSchema, rows);
    return row ? row.created_at : null;
}
