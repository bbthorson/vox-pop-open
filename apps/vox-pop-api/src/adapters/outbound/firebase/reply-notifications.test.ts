import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for `notifyNewReply` (F3 Tier 1 best-effort recipient
 * notification). Mocks `firebase-admin` with a small in-memory fake covering
 * the two doc paths this module touches: `users/{uid}` (unread count) and
 * `users/{uid}/private_data/fcm` (device tokens) — mirrors
 * `notifications.test.ts`'s firebase-admin mocking style, extended with
 * `.get()`/`.update()` since this module reads before it writes.
 */

const userDocs: Record<string, { unreadReplyCount?: number } | undefined> = {};
const fcmDocs: Record<string, { tokens?: string[] } | undefined> = {};
const userUpdateSpy = vi.fn();
const fcmUpdateSpy = vi.fn();
const sendEachForMulticast = vi.fn();

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (name: string) => {
            if (name !== 'users') throw new Error(`unexpected collection ${name}`);
            return {
                doc: (uid: string) => ({
                    get: async () => ({ exists: uid in userDocs, data: () => userDocs[uid] }),
                    update: userUpdateSpy,
                    collection: (sub: string) => {
                        if (sub !== 'private_data') throw new Error(`unexpected subcollection ${sub}`);
                        return {
                            doc: (id: string) => {
                                if (id !== 'fcm') throw new Error(`unexpected doc ${id}`);
                                return {
                                    get: async () => ({ exists: uid in fcmDocs, data: () => fcmDocs[uid] }),
                                    update: fcmUpdateSpy,
                                };
                            },
                        };
                    },
                }),
            };
        },
    }),
    // NOTE: no `messaging()` here, deliberately. The real `getAdmin()` returns
    // the bare `admin` namespace, whose `messaging()` resolves against the
    // DEFAULT app — which this service never creates (it only ever initializes a
    // named app), so calling it throws `app/no-app` in production. An earlier
    // version of this mock did expose `messaging()`, which is exactly how the
    // broken call shipped: every push silently failed while these tests passed.
    // FCM must come from `getAdminMessaging()`.
    getAdmin: () => ({
        firestore: {
            FieldValue: {
                increment: (n: number) => ({ __increment: n }),
                serverTimestamp: () => 'SERVER_TS',
                arrayRemove: (...vals: string[]) => ({ __arrayRemove: vals }),
            },
        },
    }),
    getAdminMessaging: () => ({ sendEachForMulticast }),
}));

process.env.LOG_LEVEL = 'silent';

const { notifyNewReply } = await import('./reply-notifications.js');

beforeEach(() => {
    vi.resetAllMocks();
    for (const k of Object.keys(userDocs)) delete userDocs[k];
    for (const k of Object.keys(fcmDocs)) delete fcmDocs[k];
    sendEachForMulticast.mockResolvedValue({ failureCount: 0, responses: [] });
});

describe('notifyNewReply', () => {
    it('does nothing when the recipient user document does not exist', async () => {
        await notifyNewReply('ghost-uid', { authorLabel: 'Someone', clickUrl: 'https://x/y', postId: 'p1' });

        expect(userUpdateSpy).not.toHaveBeenCalled();
        expect(sendEachForMulticast).not.toHaveBeenCalled();
    });

    it('increments unreadReplyCount even when there are no FCM tokens', async () => {
        userDocs['u-1'] = { unreadReplyCount: 0 };
        fcmDocs['u-1'] = { tokens: [] };

        await notifyNewReply('u-1', { authorLabel: 'Alice', clickUrl: 'https://x/y', postId: 'p1' });

        expect(userUpdateSpy).toHaveBeenCalledWith(
            expect.objectContaining({ unreadReplyCount: { __increment: 1 } }),
        );
        expect(sendEachForMulticast).not.toHaveBeenCalled();
    });

    it('sends a multicast FCM message with the badge count and click URL', async () => {
        userDocs['u-1'] = { unreadReplyCount: 2 };
        fcmDocs['u-1'] = { tokens: ['tok-a', 'tok-b'] };

        await notifyNewReply('u-1', { authorLabel: 'Alice', clickUrl: 'https://inbox.example/dashboard', postId: 'p1' });

        expect(sendEachForMulticast).toHaveBeenCalledWith(
            expect.objectContaining({
                notification: { title: 'New reply from Alice', body: 'Reply to your prompt' },
                tokens: ['tok-a', 'tok-b'],
                apns: { payload: { aps: { badge: 3 } } },
                webpush: expect.objectContaining({ fcmOptions: { link: 'https://inbox.example/dashboard' } }),
            }),
        );
    });

    it('cleans up stale tokens on messaging/invalid-registration-token, keeps the rest', async () => {
        userDocs['u-1'] = { unreadReplyCount: 0 };
        fcmDocs['u-1'] = { tokens: ['stale-tok', 'good-tok'] };
        sendEachForMulticast.mockResolvedValue({
            failureCount: 1,
            responses: [
                { success: false, error: { code: 'messaging/invalid-registration-token' } },
                { success: true },
            ],
        });

        await notifyNewReply('u-1', { authorLabel: 'Alice', clickUrl: 'https://x/y', postId: 'p1' });

        expect(fcmUpdateSpy).toHaveBeenCalledWith({ tokens: { __arrayRemove: ['stale-tok'] } });
    });

    it('does not touch the FCM doc when a send failure is not a stale-token error', async () => {
        userDocs['u-1'] = { unreadReplyCount: 0 };
        fcmDocs['u-1'] = { tokens: ['tok-a'] };
        sendEachForMulticast.mockResolvedValue({
            failureCount: 1,
            responses: [{ success: false, error: { code: 'messaging/internal-error' } }],
        });

        await notifyNewReply('u-1', { authorLabel: 'Alice', clickUrl: 'https://x/y', postId: 'p1' });

        expect(fcmUpdateSpy).not.toHaveBeenCalled();
    });
});
