import { buildPushPayload, type PushSubscription, type VapidKeys } from '@block65/webcrypto-web-push';
import { logger } from '../../../lib/logger.js';
import type { PushSendResult } from './expo-push.js';

/**
 * Browser Web Push (VAPID) transport — the web half of push.
 *
 * `@block65/webcrypto-web-push` does the RFC 8291 payload encryption and the
 * RFC 8292 VAPID signature with WebCrypto only, so it runs on workerd; the
 * Node `web-push` package does not (it speaks `node:https`). The result is
 * `fetch`-ready, and the subscription endpoint is the browser vendor's push
 * service (Google, Mozilla, Apple), which holds the message until the browser
 * is reachable.
 *
 * Config is three values: `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (a P-256
 * pair in the unpadded base64url form `scripts/generate-vapid-keys.mjs`
 * prints) and `VAPID_SUBJECT` (a `mailto:` or https contact the push services
 * may use to reach the operator). The public key is also what the browser
 * subscribes with, so it must match `NEXT_PUBLIC_VAPID_PUBLIC_KEY` in apps/web.
 * With any of the three unset, web push is off and says so once per send.
 */

interface WebPushMessage {
    title: string;
    body: string;
    /** Where a click on the notification goes. */
    url: string;
    /** The post the notification is about, when there is one. */
    postId?: string;
}

interface WebPushTarget {
    endpoint: string;
    keys: { p256dh: string; auth: string };
}

function vapidFromEnv(): VapidKeys | null {
    const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
    const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
    const subject = process.env.VAPID_SUBJECT?.trim();
    if (!publicKey || !privateKey || !subject) return null;
    return { publicKey, privateKey, subject };
}

/**
 * Health summary for `/health` — reports whether the three VAPID env vars are
 * bound without exposing any key material.
 */
export function webPushHealth(): {
    ok: boolean;
    hasPublicKey: boolean;
    hasPrivateKey: boolean;
    hasSubject: boolean;
} {
    const hasPublicKey = Boolean(process.env.VAPID_PUBLIC_KEY?.trim());
    const hasPrivateKey = Boolean(process.env.VAPID_PRIVATE_KEY?.trim());
    const hasSubject = Boolean(process.env.VAPID_SUBJECT?.trim());
    return {
        ok: hasPublicKey && hasPrivateKey && hasSubject,
        hasPublicKey,
        hasPrivateKey,
        hasSubject,
    };
}

/**
 * Status codes meaning the subscription is gone for good (RFC 8030 §7.3): the
 * user revoked permission or the browser dropped it. Safe to prune on sight.
 */
export const WEB_PUSH_GONE = new Set(['404', '410']);

/** A redirect answered under `redirect: 'manual'`: a 3xx, or an opaque redirect where the runtime hides it. */
function isRedirect(res: Response): boolean {
    return res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400);
}

async function sendOne(target: WebPushTarget, message: WebPushMessage, vapid: VapidKeys): Promise<PushSendResult> {
    const subscription: PushSubscription = { endpoint: target.endpoint, expirationTime: null, keys: target.keys };
    try {
        const payload = await buildPushPayload(
            {
                data: {
                    title: message.title,
                    body: message.body,
                    url: message.url,
                    ...(message.postId ? { postId: message.postId } : {}),
                },
                // A reply notification that is not delivered within a day is stale.
                options: { ttl: 24 * 60 * 60, urgency: 'normal' },
            },
            subscription,
            vapid,
        );
        // Never follow a redirect: a push service answers directly, and following
        // one would carry the VAPID-signed request to a host the endpoint
        // allowlist (`isKnownPushServiceEndpoint`) never approved. `manual`, not
        // `error`: workerd throws on `redirect: 'error'` (it only implements
        // `follow` and `manual`), which failed every send. A 3xx is refused here
        // instead. Its code is not in WEB_PUSH_GONE, so it never prunes.
        const res = await fetch(target.endpoint, { ...payload, redirect: 'manual' });
        if (isRedirect(res)) {
            await res.body?.cancel().catch(() => undefined);
            return { success: false, errorCode: String(res.status), message: `Push service redirected (${res.status}); not followed` };
        }
        if (res.ok) return { success: true };
        return { success: false, errorCode: String(res.status), message: `Push service answered ${res.status}` };
    } catch (err) {
        logger.warn({ err }, '[web-push] request failed');
        return { success: false, errorCode: null, message: err instanceof Error ? err.message : 'Network error' };
    }
}

/** Send one message to each subscription. Positional results. */
export async function sendWebPush(targets: WebPushTarget[], message: WebPushMessage): Promise<PushSendResult[]> {
    const vapid = vapidFromEnv();
    if (!vapid) {
        logger.warn('[web-push] VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT not all set; web push is off');
        return targets.map(() => ({ success: false as const, errorCode: 'not_configured', message: 'Web push is not configured' }));
    }
    return Promise.all(targets.map((target) => sendOne(target, message, vapid)));
}
