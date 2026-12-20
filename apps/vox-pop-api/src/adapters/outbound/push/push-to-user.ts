import { logger } from '../../../lib/logger.js';
import { disablePushDevice, listPushDevices, recordPushTickets } from '../../../lib/ports/bindings.js';
import { EXPO_DEVICE_GONE, sendExpoPush, type PushSendResult } from './expo-push.js';
import { sendWebPush, WEB_PUSH_GONE } from './web-push.js';

/**
 * Push one message to every device a user has registered: Expo for the mobile
 * app, Web Push (VAPID) for browsers. Then keep the Expo tickets for the
 * receipt sweep and prune the devices that said they are gone.
 *
 * Shared by the reply notification (`reply-notifications.ts`) and the
 * operators' report alerts (`lib/report-alerts.ts`). Best-effort: callers must
 * not let a failure here block their own response.
 */

export interface PushToUserMessage {
    title: string;
    body: string;
    /** URL the notification opens on click. */
    url: string;
    /** Extra fields for the Expo payload's `data`, beside `url`. */
    data?: Record<string, string>;
    /** Web push `postId`, for client routing. */
    postId?: string;
    /** The app icon badge (Expo only). Left alone when absent. */
    badge?: number;
    /** Tag for the log lines, e.g. `reply-notifications`. */
    logTag: string;
}

/** How many devices were pushed to. 0 when the user has none. */
export interface PushToUserResult {
    devices: number;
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

export async function pushToUser(uid: string, message: PushToUserMessage): Promise<PushToUserResult> {
    const devices = await listPushDevices(uid);
    if (devices.length === 0) {
        logger.debug({ uid }, `[${message.logTag}] no push devices registered; skipping push`);
        return { devices: 0 };
    }

    const { title, body } = message;
    const expo = devices.flatMap((d) => (d.kind === 'expo' ? [d.token] : []));
    const web = devices.flatMap((d) => (d.kind === 'web' ? [{ endpoint: d.token, keys: d.keys }] : []));

    const [expoResults, webResults] = await Promise.all([
        expo.length > 0
            ? sendExpoPush(expo, {
                  title,
                  body,
                  data: { url: message.url, ...message.data },
                  ...(message.badge !== undefined ? { badge: message.badge } : {}),
              })
            : Promise.resolve<PushSendResult[]>([]),
        web.length > 0
            ? sendWebPush(web, { title, body, url: message.url, ...(message.postId ? { postId: message.postId } : {}) })
            : Promise.resolve<PushSendResult[]>([]),
    ]);

    const stale: Array<{ kind: 'expo' | 'web'; token: string }> = [];
    const record = (kind: 'expo' | 'web', tokens: string[], results: PushSendResult[]) => {
        results.forEach((result, idx) => {
            if (result.success) return;
            const token = tokens[idx]!;
            logger.warn(
                { uid, kind, token, errorCode: result.errorCode, message: result.message },
                `[${message.logTag}] send failed`,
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
        await recordPushTickets(uid, tickets);
    } catch (err) {
        logger.warn({ uid, err }, `[${message.logTag}] could not record push tickets`);
    }

    // Sequential rather than parallel: best-effort cleanup on a path the caller
    // already treats as fire-and-forget, and a burst of deletes is not worth
    // the concurrency.
    for (const { kind, token } of stale) {
        await disablePushDevice(uid, kind, token);
    }
    return { devices: devices.length };
}
