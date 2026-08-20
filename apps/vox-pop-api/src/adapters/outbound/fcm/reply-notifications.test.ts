import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * `notifyNewReply` — best-effort recipient notification (F3 Tier 1).
 *
 * ## Why the store half is mocked at `lib/ports/bindings.js`
 *
 * It used to mock `firebase-admin` and assert on Firestore document writes,
 * because this module reached into Firestore itself. That is exactly what made
 * the split-brain invisible: the module read FCM tokens and incremented the
 * unread badge out of collections Wave 1 had already moved to Postgres, and a
 * suite that mocks Firestore *cannot tell* — it asserts the write it was going
 * to make anyway, in a store the running service no longer uses. Every test
 * here passed while push was silently dead on the Postgres path.
 *
 * Mocking the seam instead means these tests say nothing about which store is
 * live, which is the only honest thing they can say about it.
 *
 * ## Why the FCM half is mocked at `fcm-client.js`
 *
 * The transport and its error-envelope parsing are this module's collaborator,
 * not its job, and they have their own suite. What is tested here is the one
 * decision this module makes: which failures mean "delete the token".
 */

const incrementUnreadReplyCount = vi.fn();
const listFcmTokens = vi.fn();
const disableFcmToken = vi.fn();
const sendEach = vi.fn();

vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    incrementUnreadReplyCount,
    listFcmTokens,
    disableFcmToken,
}));

vi.mock('./fcm-client.js', () => ({ sendEach }));

process.env.LOG_LEVEL = 'silent';

const { notifyNewReply } = await import('./reply-notifications.js');

beforeEach(() => {
    vi.resetAllMocks();
    incrementUnreadReplyCount.mockResolvedValue(1);
    listFcmTokens.mockResolvedValue([]);
    sendEach.mockResolvedValue([]);
});

const opts = { authorLabel: 'Alice', clickUrl: 'https://x/y', postId: 'p1' };

/** Positional result helpers, matching `FcmSendResult`. */
const ok = { success: true } as const;
const fail = (errorCode: string) => ({ success: false, errorCode, status: 400, message: '' });

describe('notifyNewReply', () => {
    it('increments the badge through the seam, not through a store directly', async () => {
        await notifyNewReply('u-1', opts);
        expect(incrementUnreadReplyCount).toHaveBeenCalledWith('u-1');
    });

    it('increments the badge even when there are no tokens to push to', async () => {
        listFcmTokens.mockResolvedValue([]);

        await notifyNewReply('u-1', opts);

        expect(incrementUnreadReplyCount).toHaveBeenCalledWith('u-1');
        expect(sendEach).not.toHaveBeenCalled();
    });

    it('increments unconditionally — there is no recipient-existence check', async () => {
        // The old version read `users/{uid}` first and returned early if the
        // document was absent. That check is gone on purpose: a perfectly real
        // user may have no `users` row yet, so a presence test would drop every
        // notification for them. Both bindings upsert, and the uid arriving here
        // is a thread-root author Antiphony has already vouched for.
        await notifyNewReply('never-seen-before', opts);
        expect(incrementUnreadReplyCount).toHaveBeenCalledWith('never-seen-before');
    });

    it('reads tokens through the seam and sends with the badge count', async () => {
        incrementUnreadReplyCount.mockResolvedValue(3);
        listFcmTokens.mockResolvedValue(['tok-a', 'tok-b']);
        sendEach.mockResolvedValue([ok, ok]);

        await notifyNewReply('u-1', { ...opts, clickUrl: 'https://inbox.example/dashboard' });

        expect(listFcmTokens).toHaveBeenCalledWith('u-1');
        expect(sendEach).toHaveBeenCalledWith(
            ['tok-a', 'tok-b'],
            expect.objectContaining({
                notification: { title: 'New reply from Alice', body: 'Reply to your prompt' },
                // The badge is the value the increment RETURNED, not a count
                // this module computed — which is what makes it correct under
                // concurrent replies.
                apns: { payload: { aps: { badge: 3 } } },
            }),
        );
    });

    it('sends the click link as snake_case `fcm_options`, which is what REST v1 reads', async () => {
        listFcmTokens.mockResolvedValue(['tok-a']);
        sendEach.mockResolvedValue([ok]);

        await notifyNewReply('u-1', { ...opts, clickUrl: 'https://inbox.example/d' });

        // The Admin SDK accepted `fcmOptions` and translated. The REST endpoint
        // does not — it ignores the unknown field and returns 200, so a slip
        // here breaks notification click-through with no error anywhere.
        const [, message] = sendEach.mock.calls[0]!;
        expect(message.webpush.fcm_options).toEqual({ link: 'https://inbox.example/d' });
        expect(message.webpush).not.toHaveProperty('fcmOptions');
    });

    it('prunes an UNREGISTERED token through disableFcmToken, and keeps the rest', async () => {
        listFcmTokens.mockResolvedValue(['stale-tok', 'good-tok']);
        sendEach.mockResolvedValue([fail('UNREGISTERED'), ok]);

        await notifyNewReply('u-1', opts);

        expect(disableFcmToken).toHaveBeenCalledTimes(1);
        expect(disableFcmToken).toHaveBeenCalledWith('u-1', 'stale-tok');
    });

    it('prunes UNREGISTERED even when it is the only token', async () => {
        listFcmTokens.mockResolvedValue(['gone-tok']);
        sendEach.mockResolvedValue([fail('UNREGISTERED')]);

        await notifyNewReply('u-1', opts);

        expect(disableFcmToken).toHaveBeenCalledWith('u-1', 'gone-tok');
    });

    it('does not prune when a send failure is not a stale-token error', async () => {
        listFcmTokens.mockResolvedValue(['tok-a']);
        sendEach.mockResolvedValue([fail('INTERNAL')]);

        await notifyNewReply('u-1', opts);

        expect(disableFcmToken).not.toHaveBeenCalled();
    });

    it('prunes an INVALID_ARGUMENT token when another token succeeded', async () => {
        // A success in the same batch proves the message is well-formed, so the
        // remaining variable is the token.
        listFcmTokens.mockResolvedValue(['bad-tok', 'good-tok']);
        sendEach.mockResolvedValue([fail('INVALID_ARGUMENT'), ok]);

        await notifyNewReply('u-1', opts);

        expect(disableFcmToken).toHaveBeenCalledTimes(1);
        expect(disableFcmToken).toHaveBeenCalledWith('u-1', 'bad-tok');
    });

    it('prunes NOTHING when every token failed with INVALID_ARGUMENT', async () => {
        // This is the shape of a bad payload, not of bad tokens. Pruning here
        // would delete every device a user owns, permanently, over one malformed
        // message — on a best-effort path nobody is watching.
        listFcmTokens.mockResolvedValue(['tok-a', 'tok-b', 'tok-c']);
        sendEach.mockResolvedValue([
            fail('INVALID_ARGUMENT'),
            fail('INVALID_ARGUMENT'),
            fail('INVALID_ARGUMENT'),
        ]);

        await notifyNewReply('u-1', opts);

        expect(disableFcmToken).not.toHaveBeenCalled();
    });

    it('skips the send entirely when the user has no tokens', async () => {
        listFcmTokens.mockResolvedValue([]);
        await notifyNewReply('u-1', opts);
        expect(sendEach).not.toHaveBeenCalled();
        expect(disableFcmToken).not.toHaveBeenCalled();
    });
});
