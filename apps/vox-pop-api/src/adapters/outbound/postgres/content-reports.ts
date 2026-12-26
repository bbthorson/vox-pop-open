import { z } from 'zod';
import type { ReportReason, ReportSubjectType } from 'shared/types/reports';
import { REPORT_REASONS } from 'shared/types/reports';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate, sqlNumber } from '../../../lib/sql-rows.js';

/**
 * Content reports in Postgres (migration 0028, `docs/moderation.md`).
 *
 * The write side is public and anonymous, so it is built to be safe to spam:
 * the route rate-limits each client, and {@link MAX_OPEN_REPORTS_PER_SUBJECT}
 * stops any one subject's open pile from growing without bound. Past the cap a
 * report is accepted and dropped. The operator already has fifty reasons to
 * look; the fifty-first changes nothing but the table's size.
 */

/** Open reports one subject may hold. See the module note. */
export const MAX_OPEN_REPORTS_PER_SUBJECT = 50;

/** How many of a subject's free-text details the queue shows. */
const DETAILS_IN_QUEUE = 3;

export interface NewContentReport {
    subjectType: ReportSubjectType;
    subjectId: string;
    reason: ReportReason;
    details?: string;
}

/**
 * What storing a report did. `opened` is the subject's first open report (the
 * one worth alerting an operator about), `added` joined a pile that was already
 * open, and `dropped` hit the cap and wrote nothing. The caller answers the
 * reporter the same either way.
 */
export type ReportStoreOutcome = 'opened' | 'added' | 'dropped';

/**
 * Store a report.
 *
 * One statement, so the count and the insert cannot race into a 51st row by
 * more than the handful of requests that land in the same instant. The same
 * race can make two near-simultaneous first reports both read `opened`; that
 * costs one extra alert, which is the cheap side to be wrong on.
 */
export async function createContentReport(report: NewContentReport): Promise<ReportStoreOutcome> {
    const rows = await getSql()`
        WITH prior AS (
            SELECT count(*) AS n FROM content_reports
            WHERE subject_type = ${report.subjectType}
              AND subject_id = ${report.subjectId}
              AND resolved_at IS NULL
        ), inserted AS (
            INSERT INTO content_reports (id, subject_type, subject_id, reason, details)
            SELECT ${crypto.randomUUID()}, ${report.subjectType}, ${report.subjectId},
                   ${report.reason}, ${report.details ?? null}
            FROM prior
            WHERE prior.n < ${MAX_OPEN_REPORTS_PER_SUBJECT}
            RETURNING id
        )
        SELECT (SELECT n FROM prior) AS prior,
               (SELECT count(*) FROM inserted) AS inserted
    `;
    const row = parseRows(z.object({ prior: sqlNumber, inserted: sqlNumber }), rows)[0];
    if (!row || row.inserted === 0) return 'dropped';
    return row.prior === 0 ? 'opened' : 'added';
}

const GroupRowSchema = z.object({
    subject_type: z.enum(['prompt']),
    subject_id: z.string(),
    open_count: sqlNumber,
    first_reported_at: sqlDate,
    last_reported_at: sqlDate,
    // One count column per reason; see the query.
    n_spam: sqlNumber,
    n_violation: sqlNumber,
    n_misleading: sqlNumber,
    n_sexual: sqlNumber,
    n_rude: sqlNumber,
    n_other: sqlNumber,
    details: z.array(z.string()).nullable(),
    moderation_hidden_at: sqlDate.nullable(),
    moderation_reason: z.string().nullable(),
    moderation_by: z.string().nullable(),
    private_author_uid: z.string().nullable(),
});

export interface ContentReportGroup {
    subjectType: ReportSubjectType;
    subjectId: string;
    openCount: number;
    reasons: Partial<Record<ReportReason, number>>;
    firstReportedAt: Date;
    lastReportedAt: Date;
    details: string[];
    hidden: { hiddenAt: Date; reason: string | null; by: string | null } | null;
    /** Who sent it, when it is a private prompt that still exists. */
    privateAuthorUid: string | null;
}

/**
 * Open reports grouped by subject, the subject reported longest ago first, with
 * the prompt's current takedown joined in so the queue can show "already
 * hidden" without a second read. App-layer only: no Antiphony call per row.
 */
export async function listOpenReportGroups(limit: number): Promise<ContentReportGroup[]> {
    const rows = parseRows(GroupRowSchema, await getSql()`
        SELECT r.subject_type, r.subject_id,
               count(*)          AS open_count,
               min(r.created_at) AS first_reported_at,
               max(r.created_at) AS last_reported_at,
               count(*) FILTER (WHERE r.reason = 'spam')       AS n_spam,
               count(*) FILTER (WHERE r.reason = 'violation')  AS n_violation,
               count(*) FILTER (WHERE r.reason = 'misleading') AS n_misleading,
               count(*) FILTER (WHERE r.reason = 'sexual')     AS n_sexual,
               count(*) FILTER (WHERE r.reason = 'rude')       AS n_rude,
               count(*) FILTER (WHERE r.reason = 'other')      AS n_other,
               (array_agg(r.details ORDER BY r.created_at DESC)
                    FILTER (WHERE r.details IS NOT NULL))[1:${DETAILS_IN_QUEUE}] AS details,
               p.moderation_hidden_at, p.moderation_reason, p.moderation_by,
               pp.author_uid AS private_author_uid
        FROM content_reports r
        LEFT JOIN prompt_app_state p
               ON r.subject_type = 'prompt' AND p.post_id = r.subject_id
        LEFT JOIN private_prompts pp
               ON r.subject_type = 'prompt' AND pp.post_id = r.subject_id
        WHERE r.resolved_at IS NULL
        GROUP BY r.subject_type, r.subject_id,
                 p.moderation_hidden_at, p.moderation_reason, p.moderation_by, pp.author_uid
        ORDER BY min(r.created_at) ASC
        LIMIT ${limit}
    `);
    return rows.map((row) => {
        const counts: Record<ReportReason, number> = {
            spam: row.n_spam,
            violation: row.n_violation,
            misleading: row.n_misleading,
            sexual: row.n_sexual,
            rude: row.n_rude,
            other: row.n_other,
        };
        const reasons: Partial<Record<ReportReason, number>> = {};
        for (const reason of REPORT_REASONS) {
            if (counts[reason] > 0) reasons[reason] = counts[reason];
        }
        return {
            subjectType: row.subject_type,
            subjectId: row.subject_id,
            openCount: row.open_count,
            reasons,
            firstReportedAt: row.first_reported_at,
            lastReportedAt: row.last_reported_at,
            details: row.details ?? [],
            hidden: row.moderation_hidden_at
                ? { hiddenAt: row.moderation_hidden_at, reason: row.moderation_reason, by: row.moderation_by }
                : null,
            privateAuthorUid: row.private_author_uid,
        };
    });
}

/**
 * Close every open report on one subject. Answers how many it closed, so the
 * caller can tell "nothing was open" (already handled, or a stale screen) from
 * a resolution.
 */
export async function resolveContentReports(
    subjectType: ReportSubjectType,
    subjectId: string,
    resolution: 'hide' | 'dismiss',
    by: string,
): Promise<number> {
    const rows = await getSql()`
        UPDATE content_reports
            SET resolved_at = now(), resolution = ${resolution}, resolved_by = ${by}
        WHERE subject_type = ${subjectType}
          AND subject_id = ${subjectId}
          AND resolved_at IS NULL
        RETURNING id
    `;
    return parseRows(z.object({ id: z.string() }), rows).length;
}

/** Open reports, all subjects. The Overview tile. */
export async function countOpenReports(): Promise<number> {
    const rows = parseRows(
        z.object({ n: sqlNumber }),
        await getSql()`SELECT count(*) AS n FROM content_reports WHERE resolved_at IS NULL`,
    );
    return rows[0]?.n ?? 0;
}

/**
 * Open reports and when the oldest of them arrived. The daily reminder
 * (`lib/report-alerts.ts`) says how close the queue is to the response time.
 */
export async function openReportsSummary(): Promise<{ count: number; oldest: Date | null }> {
    const rows = parseRows(
        z.object({ n: sqlNumber, oldest: sqlDate.nullable() }),
        await getSql()`
            SELECT count(*) AS n, min(created_at) AS oldest
            FROM content_reports WHERE resolved_at IS NULL
        `,
    );
    return { count: rows[0]?.n ?? 0, oldest: rows[0]?.oldest ?? null };
}
