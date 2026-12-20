import { REPORT_REASON_LABELS, type ReportReason } from 'shared/types/reports';
import { pushToUser } from '../adapters/outbound/push/push-to-user.js';
import { listAdminDids } from '../middleware/admin-auth.js';
import { findUidsByDids, openReportsSummary, rateLimitStore } from './ports/bindings.js';
import { isNeonConfigured } from './neon.js';
import { logger } from './logger.js';

/**
 * Tell the operators about content reports (`docs/moderation.md` § Alerts).
 *
 * Two pushes, both to every device of every account on `ADMIN_DIDS`:
 *
 * - **A new report**, when a prompt gets its first open report
 *   ({@link alertOperatorsOfReport}). Later reports on the same prompt join a
 *   pile the operator already knows about and send nothing.
 * - **A daily reminder** while anything is open ({@link runReportReminder}),
 *   counting down to the response time. Alerts can be throttled, and a push
 *   can be missed; the reminder is what makes the response time hold anyway.
 *
 * The push says only the reason. Never the prompt's text: it lands on a lock
 * screen, and what was reported may be exactly what should not be on one.
 *
 * Operators are named by DID and devices are registered by uid, so an operator
 * who has never signed in to Vox Pop, or has no device registered for
 * notifications, is not alerted. Both are logged at warn, since an alert that
 * reaches nobody looks the same as a quiet queue.
 */

/** Days the operators commit to act within. `docs/moderation.md`. */
export const REPORT_RESPONSE_DAYS = 7;

/**
 * New-report alerts per hour, all prompts together. Reporting is public and
 * anonymous, so a burst across many prompts must not become a burst of pushes.
 * Past this the reports are still stored and the daily reminder counts them.
 */
export const REPORT_ALERTS_PER_HOUR = 10;

/**
 * The UTC hour the daily reminder goes out: 16:07, which is 8:07 in Pacific
 * standard time. It rides the hourly cron (`worker.ts`), which fires at :07.
 */
export const REPORT_REMINDER_HOUR_UTC = 16;

const DAY_MS = 24 * 60 * 60 * 1000;
const ALERT_BUCKET = 'ratelimit_report-alert_global';

function queueUrl(): string {
    const base = (process.env.APP_BASE_URL || 'https://inbox.voxpop.audio').replace(/\/+$/, '');
    return `${base}/admin/reports`;
}

/** Push to every operator. Answers how many devices it reached. */
async function pushToOperators(message: { title: string; body: string; postId?: string }): Promise<number> {
    const dids = listAdminDids();
    if (dids.length === 0) {
        logger.warn('[report-alerts] ADMIN_DIDS is empty; nobody to alert');
        return 0;
    }
    const uids = await findUidsByDids(dids);
    const results = await Promise.allSettled(
        uids.map((uid) =>
            pushToUser(uid, {
                title: message.title,
                body: message.body,
                url: queueUrl(),
                ...(message.postId ? { postId: message.postId, data: { postId: message.postId } } : {}),
                logTag: 'report-alerts',
            }),
        ),
    );
    const devices = results.reduce((n, r) => n + (r.status === 'fulfilled' ? r.value.devices : 0), 0);
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed > 0) logger.warn({ failed, operators: uids.length }, '[report-alerts] some operator pushes failed');
    if (devices === 0) {
        logger.warn(
            { operators: dids.length, signedIn: uids.length },
            '[report-alerts] no operator has a device registered for notifications; the alert reached nobody',
        );
    }
    return devices;
}

/**
 * Alert the operators that a prompt has been reported. Call it only for a
 * prompt's first open report (`createContentReport` answers `opened`).
 * Best-effort: never throws.
 */
export async function alertOperatorsOfReport(report: { subjectId: string; reason: ReportReason }): Promise<void> {
    try {
        let allowed = true;
        try {
            allowed = await rateLimitStore.hit(ALERT_BUCKET, REPORT_ALERTS_PER_HOUR, 60 * 60 * 1000);
        } catch (err) {
            // A throttle that cannot be read lets the alert through: a missed
            // alert is the worse failure, and the hourly cap is a courtesy.
            logger.warn({ err }, '[report-alerts] alert throttle unavailable; sending anyway');
        }
        if (!allowed) {
            logger.info({ subjectId: report.subjectId }, '[report-alerts] hourly alert cap reached; left to the daily reminder');
            return;
        }
        await pushToOperators({
            title: `New report: ${REPORT_REASON_LABELS[report.reason]}`,
            body: 'A prompt was reported. Open the queue to review it.',
            postId: report.subjectId,
        });
    } catch (err) {
        logger.warn({ err, subjectId: report.subjectId }, '[report-alerts] could not alert the operators');
    }
}

/** The reminder's wording, given the open count and the oldest report's age. */
export function reminderText(count: number, ageDays: number): { title: string; body: string } {
    const title = `${count} open report${count === 1 ? '' : 's'}`;
    const age = ageDays === 0 ? 'today' : `${ageDays} day${ageDays === 1 ? '' : 's'} ago`;
    const left = REPORT_RESPONSE_DAYS - ageDays;
    const body =
        left > 0
            ? `The oldest came in ${age}. Due within ${left} day${left === 1 ? '' : 's'}.`
            : `The oldest came in ${age}, past the ${REPORT_RESPONSE_DAYS}-day response time.`;
    return { title, body };
}

/**
 * The daily reminder. Runs on every hourly cron and sends only in
 * {@link REPORT_REMINDER_HOUR_UTC}, and only while reports are open.
 */
export async function runReportReminder(
    now: Date = new Date(),
): Promise<{ sent: boolean; open: number; devices: number }> {
    if (now.getUTCHours() !== REPORT_REMINDER_HOUR_UTC || !isNeonConfigured()) {
        return { sent: false, open: 0, devices: 0 };
    }
    const { count, oldest } = await openReportsSummary();
    if (count === 0 || !oldest) return { sent: false, open: 0, devices: 0 };
    const ageDays = Math.max(0, Math.floor((now.getTime() - oldest.getTime()) / DAY_MS));
    const devices = await pushToOperators(reminderText(count, ageDays));
    return { sent: true, open: count, devices };
}
