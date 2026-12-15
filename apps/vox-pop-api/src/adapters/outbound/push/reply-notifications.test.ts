import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * `notifyNewReply` — best-effort recipient notification (F3 Tier 1).
 *
 * The store half is mocked at `lib/ports/bindings.js` — the seam this module
 * imports — rather than at a store, so these tests say nothing about which store
 * is live (Wave 1 hid a split-brain behind store-level mocks). The two transports
 * are mocked at their own modules and have their own suites. What is tested here
 * is the decision this module makes: what to send where, and which failures mean
 * "delete the device".
 */

const incrementUnreadReplyCount = vi.fn();
const listPushDevices = vi.fn();
const disablePushDevice = vi.fn();
const recordPushTickets = vi.fn();
const sendExpoPush = vi.fn();
const sendWebPush = vi.fn();

vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    incrementUnreadReplyCount,
    listPushDevices,
    disablePushDevice,
    recordPushTickets,
}));

vi.mock('./expo-push.js', async (orig) => ({
    ...(await orig<typeof import('./expo-push.js')>()),
    sendExpoPush,
}));
vi.mock('./web-push.js', async (orig) => ({
    ...(await orig<typeof import('./web-push.js')>()),
    sendWebPush,
}));

const { notifyNewReply } = await import('./reply-notifications.js');

beforeEach(() => {
    vi.resetAllMocks();
    incrementUnreadReplyCount.mockResolvedValue(1);
    listPushDevices.mockResolvedValue([]);
    sendExpoPush.mockResolvedValue([]);
    sendWebPush.mockResolvedValue([]);
    recordPushTickets.mockResolvedValue(undefined);
});

const opts = { authorLabel: 'Alice', clickUrl: 'https://x/y', postId: 'p1' };
const keys = { p256dh: 'p', auth: 'a' };
const expoDevice = (n: string) => ({ kind: 'expo' as const, token: `ExponentPushToken[${n}]` });
const webDevice = (n: string) => ({ kind: 'web' as const, token: `https://push.example/${n}`, keys });

const ok = { success: true } as const;
const fail = (errorCode: string | null) => ({ success: false, errorCode, message: '' });

describe('notifyNewReply', () => {
    it('increments the badge through the seam, even with no devices to push to', async () => {
        await notifyNewReply('u-1', opts);
        expect(incrementUnreadReplyCount).toHaveBeenCalledWith('u-1');
        expect(sendExpoPush).not.toHaveBeenCalled();
        expect(sendWebPush).not.toHaveBeenCalled();
    });

    it('increments unconditionally — there is no recipient-existence check', async () => {
        // A perfectly real user may have no `users` row yet, so a presence test
        // would drop every notification for them. Both bindings upsert.
        await notifyNewReply('never-seen-before', opts);
        expect(incrementUnreadReplyCount).toHaveBeenCalledWith('never-seen-before');
    });

    it('sends expo devices through Expo with the badge the increment returned', async () => {
        incrementUnreadReplyCount.mockResolvedValue(3);
        listPushDevices.mockResolvedValue([expoDevice('a'), expoDevice('b')]);
        sendExpoPush.mockResolvedValue([ok, ok]);

        await notifyNewReply('u-1', { ...opts, clickUrl: 'https://inbox.example/dashboard' });

        expect(sendExpoPush).toHaveBeenCalledWith(
            ['ExponentPushToken[a]', 'ExponentPushToken[b]'],
            {
                title: 'New reply from Alice',
                body: 'Reply to your prompt',
                data: { url: 'https://inbox.example/dashboard', postId: 'p1' },
                // The value the increment RETURNED, not a count computed here —
                // which is what makes it correct under concurrent replies.
                badge: 3,
            },
        );
        expect(sendWebPush).not.toHaveBeenCalled();
    });

    it("tells a follower why, and leaves their unread badge alone: the reply isn't in their inbox", async () => {
        listPushDevices.mockResolvedValue([expoDevice('a')]);
        sendExpoPush.mockResolvedValue([ok]);

        await notifyNewReply('u-follower', { ...opts, reason: 'follower' });

        expect(incrementUnreadReplyCount).not.toHaveBeenCalled();
        expect(sendExpoPush).toHaveBeenCalledWith(['ExponentPushToken[a]'], {
            title: 'New reply from Alice',
            body: 'Reply to a prompt you follow',
            data: { url: 'https://x/y', postId: 'p1' },
            badge: undefined,
        });
    });

    it('sends web devices through Web Push with the click url and post id', async () => {
        listPushDevices.mockResolvedValue([webDevice('w')]);
        sendWebPush.mockResolvedValue([ok]);

        await notifyNewReply('u-1', opts);

        expect(sendWebPush).toHaveBeenCalledWith(
            [{ endpoint: 'https://push.example/w', keys }],
            { title: 'New reply from Alice', body: 'Reply to your prompt', url: 'https://x/y', postId: 'p1' },
        );
        expect(sendExpoPush).not.toHaveBeenCalled();
    });

    it('still delivers to web when the Expo send rejects outright', async () => {
        listPushDevices.mockResolvedValue([expoDevice('a'), webDevice('w')]);
        sendExpoPush.mockResolvedValue([fail('http_500')]);
        sendWebPush.mockResolvedValue([ok]);

        await notifyNewReply('u-1', opts);

        expect(sendWebPush).toHaveBeenCalledTimes(1);
        expect(disablePushDevice).not.toHaveBeenCalled();
    });

    it('prunes an expo DeviceNotRegistered, and keeps the rest', async () => {
        listPushDevices.mockResolvedValue([expoDevice('stale'), expoDevice('good')]);
        sendExpoPush.mockResolvedValue([fail('DeviceNotRegistered'), ok]);

        await notifyNewReply('u-1', opts);

        expect(disablePushDevice).toHaveBeenCalledTimes(1);
        expect(disablePushDevice).toHaveBeenCalledWith('u-1', 'expo', 'ExponentPushToken[stale]');
    });

    it.each(['404', '410'])('prunes a web subscription the push service reports gone (%s)', async (code) => {
        listPushDevices.mockResolvedValue([webDevice('gone')]);
        sendWebPush.mockResolvedValue([fail(code)]);

        await notifyNewReply('u-1', opts);

        expect(disablePushDevice).toHaveBeenCalledWith('u-1', 'web', 'https://push.example/gone');
    });

    it.each([
        ['an Expo rate limit', 'expo', 'MessageRateExceeded'],
        ['an Expo credential problem', 'expo', 'InvalidCredentials'],
        ['an unparseable Expo failure', 'expo', null],
        ['a web push server error', 'web', '503'],
        ['an unconfigured web sender', 'web', 'not_configured'],
        ['a web 400 (a bad payload, not a bad device)', 'web', '400'],
    ] as const)('does not prune on %s', async (_name, kind, code) => {
        listPushDevices.mockResolvedValue([kind === 'expo' ? expoDevice('a') : webDevice('a')]);
        (kind === 'expo' ? sendExpoPush : sendWebPush).mockResolvedValue([fail(code)]);

        await notifyNewReply('u-1', opts);

        expect(disablePushDevice).not.toHaveBeenCalled();
    });

    it('does not prune an expo device on a web-only gone code, or the reverse', async () => {
        listPushDevices.mockResolvedValue([expoDevice('a'), webDevice('w')]);
        sendExpoPush.mockResolvedValue([fail('404')]);
        sendWebPush.mockResolvedValue([fail('DeviceNotRegistered')]);

        await notifyNewReply('u-1', opts);

        expect(disablePushDevice).not.toHaveBeenCalled();
    });

    it('records the accepted Expo tickets against their tokens, for the receipt sweep', async () => {
        listPushDevices.mockResolvedValue([expoDevice('a'), expoDevice('b'), expoDevice('c')]);
        sendExpoPush.mockResolvedValue([
            { success: true, ticketId: 't-a' },
            fail('MessageRateExceeded'),
            { success: true, ticketId: 't-c' },
        ]);

        await notifyNewReply('u-1', opts);

        expect(recordPushTickets).toHaveBeenCalledWith('u-1', [
            { ticketId: 't-a', token: 'ExponentPushToken[a]' },
            { ticketId: 't-c', token: 'ExponentPushToken[c]' },
        ]);
    });

    it('still prunes when recording the tickets fails', async () => {
        listPushDevices.mockResolvedValue([expoDevice('stale'), expoDevice('good')]);
        sendExpoPush.mockResolvedValue([fail('DeviceNotRegistered'), { success: true, ticketId: 't' }]);
        recordPushTickets.mockRejectedValue(new Error('neon down'));

        await notifyNewReply('u-1', opts);

        expect(disablePushDevice).toHaveBeenCalledWith('u-1', 'expo', 'ExponentPushToken[stale]');
    });
});
