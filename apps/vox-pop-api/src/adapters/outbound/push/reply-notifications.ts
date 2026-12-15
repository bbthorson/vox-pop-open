import { logger } from '../../../lib/logger.js';
import {
    disablePushDevice,
    incrementUnreadReplyCount,
    listPushDevices,
    recordPushTickets,
} from '../../../lib/ports/bindings.js';
import { EXPO_DEVICE_GONE, sendExpoPush, type PushSendResult } from './expo-push.js';
import { sendWebPush, WEB_PUSH_GONE } from './web-push.js';

/**
 * Best-effort recipient notification for a newly-created reply (F3 Tier 1).
 * Called from the BFF's create-reply orchestration (`lib/reply-creation.ts`).
 *
 * Increments the recipient's unread-reply badge, which `users-actions.ts`'s
 * `POST /badges/read` resets — without this, that endpoint's counter would
 * always reset 0→0 — then pushes to every registered device: Expo push for the
 * mobile app, Web Push (VAPID) for browsers. Neither goes through Firebase from
 * this service.
 *
 * Callers MUST treat this as best-effort: wrap in try/catch and never let a
 * notification failure block the reply-creation response.
 *
 * Store access goes through `lib/ports/bindings.ts` (Wave 1 shipped a silent
 * split-brain when this module read tokens and badges from a different store
 * than the one the routes wrote to).
 */

interface NotifyNewReplyOptions {
    /** Sender label for the notification title (handle, display name, or "Someone"). */
    authorLabel: string;
    /** URL the notification opens on click. */
    clickUrl: string;
    /** The reply's post id — included in the push payload for client routing. */
    postId: string;
    /**
     * Why this person hears about it. `recipient` (the default) is the person
     * the reply answers: it lands in their inbox, so it counts toward their
     * unread badge. `follower` follows the reply's org prompt
     * (`specs/organizations.md` § 3): the reply is not in their inbox, so the
     * badge is left alone, and the body says why they were told.
     */
    reason?: 'recipient' | 'follower';
}

/**
 * Which failures mean "delete this device".
 *
 * Only ones that say the device itself is gone: Expo's `DeviceNotRegistered`
 * (uninstalled, or the token was rotated) and Web Push 404/410 (the user revoked
 * permission or the browser dropped the subscription). Everything else —
 * transport errors, rate limits, an unconfigured sender, a bad credential — says
 * nothing about the device, and pruning on it would silently unregister every
 * device a user owns over a problem on our side.
 */
function isGone(kind: 'expo' | 'web', result: PushSendResult): boolean {
    if (result.success) return false;
    return kind === 'expo' ? result.errorCode === EXPO_DEVICE_GONE : WEB_PUSH_GONE.has(result.errorCode ?? '');
}

export async function notifyNewReply(recipientUid: string, opts: NotifyNewReplyOptions): Promise<void> {
    const isFollower = opts.reason === 'follower';
    const [newUnreadCount, devices] = await Promise.all([
        isFollower ? Promise.resolve(undefined) : incrementUnreadReplyCount(recipientUid),
        listPushDevices(recipientUid),
    ]);

    if (devices.length === 0) {
        logger.debug({ recipientUid }, '[reply-notifications] no push devices registered; skipping push');
        return;
    }

    const title = `New reply from ${opts.authorLabel}`;
    const body = isFollower ? 'Reply to a prompt you follow' : 'Reply to your prompt';

    const expo = devices.flatMap((d) => (d.kind === 'expo' ? [d.token] : []));
    const web = devices.flatMap((d) => (d.kind === 'web' ? [{ endpoint: d.token, keys: d.keys }] : []));

    const [expoResults, webResults] = await Promise.all([
        expo.length > 0
            ? sendExpoPush(expo, { title, body, data: { url: opts.clickUrl, postId: opts.postId }, badge: newUnreadCount })
            : Promise.resolve<PushSendResult[]>([]),
        web.length > 0
            ? sendWebPush(web, { title, body, url: opts.clickUrl, postId: opts.postId })
            : Promise.resolve<PushSendResult[]>([]),
    ]);

    const stale: Array<{ kind: 'expo' | 'web'; token: string }> = [];
    const record = (kind: 'expo' | 'web', tokens: string[], results: PushSendResult[]) => {
        results.forEach((result, idx) => {
            if (result.success) return;
            const token = tokens[idx]!;
            logger.warn(
                { recipientUid, kind, token, errorCode: result.errorCode, message: result.message },
                '[reply-notifications] send failed',
            );
            if (isGone(kind, result)) stale.push({ kind, token });
        });
    };
    record('expo', expo, expoResults);
    record('web', web.map((w) => w.endpoint), webResults);

    // Keep the accepted Expo tickets: a device APNs or FCM rejects after Expo
    // took the message only shows up in the receipt, which the hourly sweep
    // (`lib/push-receipt-sweep.ts`) fetches and prunes on.
    const tickets = expoResults.flatMap((result, idx) =>
        result.success && result.ticketId ? [{ ticketId: result.ticketId, token: expo[idx]! }] : [],
    );
    try {
        await recordPushTickets(recipientUid, tickets);
    } catch (err) {
        logger.warn({ recipientUid, err }, '[reply-notifications] could not record push tickets');
    }

    // Sequential rather than parallel: this is best-effort cleanup on a path the
    // caller already treats as fire-and-forget, and a burst of deletes is not
    // worth the concurrency.
    for (const { kind, token } of stale) {
        await disablePushDevice(recipientUid, kind, token);
    }
}
