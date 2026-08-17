import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * `notifyNewReply` — best-effort recipient notification (F3 Tier 1).
 *
 * ## Why this suite is mocked at `lib/ports/bindings.js` now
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
 * live, which is the only honest thing they can say about it. If someone
 * reintroduces a direct Firestore call, ESLint fails
 * (`vox-pop/no-firebase-data-access` in this workspace's config) rather than
 * these tests quietly continuing to pass.
 *
 * `getAdminMessaging` is still mocked here, because FCM is genuinely this
 * module's job — see the note below on why it must not come from `getAdmin()`.
 */

const incrementUnreadReplyCount = vi.fn();
const listFcmTokens = vi.fn();
const disableFcmToken = vi.fn();
const sendEachForMulticast = vi.fn();

vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    incrementUnreadReplyCount,
    listFcmTokens,
    disableFcmToken,
}));

vi.mock('../../../lib/firebase-admin.js', () => ({
    // NOTE: no `getAdmin().messaging()` here, deliberately. The real `getAdmin()`
    // returns the bare `admin` namespace, whose `messaging()` resolves against
    // the DEFAULT app — which this service never creates (it only ever
    // initializes a named app), so calling it throws `app/no-app` in production.
    // An earlier version of this mock did expose `messaging()`, which is exactly
    // how the broken call shipped: every push silently failed while these tests
    // passed. FCM must come from `getAdminMessaging()`.
    getAdminMessaging: () => ({ sendEachForMulticast }),
}));

process.env.LOG_LEVEL = 'silent';

const { notifyNewReply } = await import('./reply-notifications.js');

beforeEach(() => {
    vi.resetAllMocks();
    incrementUnreadReplyCount.mockResolvedValue(1);
    listFcmTokens.mockResolvedValue([]);
    sendEachForMulticast.mockResolvedValue({ failureCount: 0, responses: [] });
});

const opts = { authorLabel: 'Alice', clickUrl: 'https://x/y', postId: 'p1' };

describe('notifyNewReply', () => {
    it('increments the badge through the seam, not through Firestore', async () => {
        await notifyNewReply('u-1', opts);
        expect(incrementUnreadReplyCount).toHaveBeenCalledWith('u-1');
    });

    it('increments the badge even when there are no tokens to push to', async () => {
        listFcmTokens.mockResolvedValue([]);

        await notifyNewReply('u-1', opts);

        expect(incrementUnreadReplyCount).toHaveBeenCalledWith('u-1');
        expect(sendEachForMulticast).not.toHaveBeenCalled();
    });

    it('increments unconditionally — there is no recipient-existence check', async () => {
        // The old version read `users/{uid}` first and returned early if the
        // document was absent. That check is gone on purpose: between Wave 1 and
        // Wave 4 a perfectly real user has no `users` row in Postgres yet, so a
        // presence test would drop every notification for them. Both bindings
        // upsert, and the uid arriving here is a thread-root author Antiphony
        // has already vouched for — so there is no unauthenticated id to guard
        // against, which is what the check was really protecting.
        await notifyNewReply('never-seen-before', opts);
        expect(incrementUnreadReplyCount).toHaveBeenCalledWith('never-seen-before');
    });

    it('reads tokens through the seam and sends a multicast with the badge count', async () => {
        incrementUnreadReplyCount.mockResolvedValue(3);
        listFcmTokens.mockResolvedValue(['tok-a', 'tok-b']);

        await notifyNewReply('u-1', { ...opts, clickUrl: 'https://inbox.example/dashboard' });

        expect(listFcmTokens).toHaveBeenCalledWith('u-1');
        expect(sendEachForMulticast).toHaveBeenCalledWith(
            expect.objectContaining({
                notification: { title: 'New reply from Alice', body: 'Reply to your prompt' },
                tokens: ['tok-a', 'tok-b'],
                // The badge is the value the increment RETURNED, not a count
                // this module computed — which is what makes it correct under
                // concurrent replies on the Postgres path.
                apns: { payload: { aps: { badge: 3 } } },
                webpush: expect.objectContaining({
                    fcmOptions: { link: 'https://inbox.example/dashboard' },
                }),
            }),
        );
    });

    it('prunes a stale token through disableFcmToken, and keeps the rest', async () => {
        listFcmTokens.mockResolvedValue(['stale-tok', 'good-tok']);
        sendEachForMulticast.mockResolvedValue({
            failureCount: 1,
            responses: [
                { success: false, error: { code: 'messaging/invalid-registration-token' } },
                { success: true },
            ],
        });

        await notifyNewReply('u-1', opts);

        expect(disableFcmToken).toHaveBeenCalledTimes(1);
        expect(disableFcmToken).toHaveBeenCalledWith('u-1', 'stale-tok');
    });

    it('prunes on registration-token-not-registered too', async () => {
        listFcmTokens.mockResolvedValue(['gone-tok']);
        sendEachForMulticast.mockResolvedValue({
            failureCount: 1,
            responses: [
                { success: false, error: { code: 'messaging/registration-token-not-registered' } },
            ],
        });

        await notifyNewReply('u-1', opts);

        expect(disableFcmToken).toHaveBeenCalledWith('u-1', 'gone-tok');
    });

    it('does not prune when a send failure is not a stale-token error', async () => {
        listFcmTokens.mockResolvedValue(['tok-a']);
        sendEachForMulticast.mockResolvedValue({
            failureCount: 1,
            responses: [{ success: false, error: { code: 'messaging/internal-error' } }],
        });

        await notifyNewReply('u-1', opts);

        expect(disableFcmToken).not.toHaveBeenCalled();
    });
});
