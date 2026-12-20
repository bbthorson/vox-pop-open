import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Operator alerts for content reports (`docs/moderation.md` § Alerts).
 *
 * The decisions under test: who is pushed to, what the push says (the reason,
 * never the prompt), the hourly cap on new-report alerts, and when the daily
 * reminder goes out. The push transport has its own suite.
 */

const findUidsByDids = vi.fn();
const openReportsSummary = vi.fn();
const hit = vi.fn();
const pushToUser = vi.fn();

vi.mock('./ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('./ports/bindings.js')>()),
    findUidsByDids: (...args: unknown[]) => findUidsByDids(...args),
    openReportsSummary: () => openReportsSummary(),
    rateLimitStore: { hit: (...args: unknown[]) => hit(...args) },
}));
vi.mock('../adapters/outbound/push/push-to-user.js', () => ({
    pushToUser: (...args: unknown[]) => pushToUser(...args),
}));
vi.mock('./neon.js', async (orig) => ({
    ...(await orig<typeof import('./neon.js')>()),
    isNeonConfigured: () => true,
}));

const { alertOperatorsOfReport, reminderText, runReportReminder, REPORT_ALERTS_PER_HOUR, REPORT_REMINDER_HOUR_UTC } =
    await import('./report-alerts.js');

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('ADMIN_DIDS', 'did:plc:op1,did:plc:op2');
    vi.stubEnv('APP_BASE_URL', 'https://inbox.example');
    findUidsByDids.mockResolvedValue(['u-op1', 'u-op2']);
    hit.mockResolvedValue(true);
    pushToUser.mockResolvedValue({ devices: 1 });
});

describe('alertOperatorsOfReport', () => {
    it('pushes the reason, and a link to the queue, to every operator', async () => {
        await alertOperatorsOfReport({ subjectId: 'p1', reason: 'sexual' });

        expect(findUidsByDids).toHaveBeenCalledWith(['did:plc:op1', 'did:plc:op2']);
        expect(pushToUser).toHaveBeenCalledTimes(2);
        expect(pushToUser).toHaveBeenCalledWith('u-op1', {
            title: 'New report: Unwanted sexual content',
            body: 'A prompt was reported. Open the queue to review it.',
            url: 'https://inbox.example/admin/reports',
            postId: 'p1',
            data: { postId: 'p1' },
            logTag: 'report-alerts',
        });
    });

    it('stops at the hourly cap, leaving the rest to the reminder', async () => {
        hit.mockResolvedValueOnce(false);

        await alertOperatorsOfReport({ subjectId: 'p1', reason: 'spam' });

        expect(hit).toHaveBeenCalledWith(expect.any(String), REPORT_ALERTS_PER_HOUR, 60 * 60 * 1000);
        expect(pushToUser).not.toHaveBeenCalled();
    });

    it('sends anyway when the throttle cannot be read', async () => {
        hit.mockRejectedValueOnce(new Error('database offline'));

        await alertOperatorsOfReport({ subjectId: 'p1', reason: 'spam' });

        expect(pushToUser).toHaveBeenCalledTimes(2);
    });

    it('alerts nobody, without throwing, when ADMIN_DIDS is empty', async () => {
        vi.stubEnv('ADMIN_DIDS', '');

        await alertOperatorsOfReport({ subjectId: 'p1', reason: 'spam' });

        expect(findUidsByDids).not.toHaveBeenCalled();
        expect(pushToUser).not.toHaveBeenCalled();
    });

    it('never throws, and one failed operator does not cost the other', async () => {
        pushToUser.mockRejectedValueOnce(new Error('push down'));

        await expect(alertOperatorsOfReport({ subjectId: 'p1', reason: 'spam' })).resolves.toBeUndefined();
        expect(pushToUser).toHaveBeenCalledTimes(2);

        findUidsByDids.mockRejectedValueOnce(new Error('database offline'));
        await expect(alertOperatorsOfReport({ subjectId: 'p1', reason: 'spam' })).resolves.toBeUndefined();
    });
});

describe('runReportReminder', () => {
    const at = (hour: number) => new Date(Date.UTC(2026, 11, 20, hour, 7));

    it('sends once a day, in the reminder hour, while reports are open', async () => {
        openReportsSummary.mockResolvedValue({ count: 3, oldest: new Date(Date.UTC(2026, 11, 18, 9)) });

        expect((await runReportReminder(at(REPORT_REMINDER_HOUR_UTC - 1))).sent).toBe(false);
        expect(pushToUser).not.toHaveBeenCalled();

        const result = await runReportReminder(at(REPORT_REMINDER_HOUR_UTC));
        expect(result).toEqual({ sent: true, open: 3, devices: 2 });
        expect(pushToUser).toHaveBeenCalledWith('u-op1', {
            title: '3 open reports',
            body: 'The oldest came in 2 days ago. Due within 5 days.',
            url: 'https://inbox.example/admin/reports',
            logTag: 'report-alerts',
        });
    });

    it('sends nothing when the queue is empty', async () => {
        openReportsSummary.mockResolvedValue({ count: 0, oldest: null });

        expect((await runReportReminder(at(REPORT_REMINDER_HOUR_UTC))).sent).toBe(false);
        expect(pushToUser).not.toHaveBeenCalled();
    });
});

describe('reminderText', () => {
    it('counts down to the response time, then says it has passed', () => {
        expect(reminderText(1, 0)).toEqual({ title: '1 open report', body: 'The oldest came in today. Due within 7 days.' });
        expect(reminderText(2, 6).body).toBe('The oldest came in 6 days ago. Due within 1 day.');
        expect(reminderText(2, 7).body).toBe('The oldest came in 7 days ago, past the 7-day response time.');
    });
});
