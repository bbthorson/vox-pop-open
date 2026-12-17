import { PushDeviceSchema, type PushDevice } from 'shared/api-codecs';

/**
 * Browser half of Web Push (VAPID): subscribe through the service worker's
 * `PushManager`, and turn the subscription into the device the BFF stores
 * (`POST /notifications/register-device`).
 *
 * No SDK. The page needs only the standard `PushManager` API and the VAPID
 * public key, which must be the same key the BFF signs with
 * (`VAPID_PUBLIC_KEY` on `vox-pop-api`; generate the pair with
 * `apps/vox-pop-api/scripts/generate-vapid-keys.mjs`).
 */

/** The VAPID public key the browser subscribes with. */
export const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;

/**
 * Does this browser have everything Web Push needs?
 *
 * Each check is its own because the missing piece differs by platform: iOS
 * Safari outside an installed home-screen app has no `PushManager` or
 * `Notification` at all, so a bare reference throws instead of answering no.
 */
export function isWebPushSupported(): boolean {
    return (
        typeof window !== 'undefined' &&
        'serviceWorker' in navigator &&
        'PushManager' in window &&
        'Notification' in window
    );
}

/** The `applicationServerKey` form of a base64url VAPID public key. */
export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
    const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
    const raw = atob((base64Url + padding).replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(new ArrayBuffer(raw.length));
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    return bytes;
}

/** Compare a PushSubscription's applicationServerKey against an expected VAPID public key. */
export function hasMatchingApplicationServerKey(
    subscription: PushSubscription,
    vapidPublicKey: string,
): boolean {
    const currentKey = subscription.options?.applicationServerKey;
    if (!currentKey) return false;
    const expected = urlBase64ToUint8Array(vapidPublicKey);
    if (currentKey.byteLength !== expected.byteLength) return false;
    const actual = new Uint8Array(currentKey);
    for (let i = 0; i < actual.length; i += 1) {
        if (actual[i] !== expected[i]) return false;
    }
    return true;
}

/** The active service worker registration, registering `/sw.js` if there is none yet. */
async function ensureRegistration(): Promise<ServiceWorkerRegistration> {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing?.active) return existing;
    if (!existing) {
        await navigator.serviceWorker.register('/sw.js');
    }
    // `register` (and an installing/waiting registration) resolves before the
    // worker is active, and `pushManager.subscribe` requires an active worker.
    return navigator.serviceWorker.ready;
}

/** The existing subscription for this browser, or null. Never prompts. */
export async function getCurrentSubscription(): Promise<PushSubscription | null> {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration ? registration.pushManager.getSubscription() : null;
}

/** Subscribe (or return the existing subscription if its VAPID key matches). */
export async function subscribeToPush(vapidPublicKey: string): Promise<PushSubscription> {
    const registration = await ensureRegistration();
    const existing = await registration.pushManager.getSubscription();
    if (existing) {
        if (hasMatchingApplicationServerKey(existing, vapidPublicKey)) {
            return existing;
        }
        // Stale subscription from an older VAPID key (e.g. pre-2026-10 Firebase/FCM):
        // drop it so the push service issues one bound to the current keypair.
        await existing.unsubscribe();
    }
    return registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    });
}

/**
 * The device to register for a subscription, validated against the same schema
 * the BFF applies. Throws if the browser handed back a subscription without the
 * keys encryption needs (it should not).
 */
export function toPushDevice(subscription: PushSubscription): PushDevice {
    const { endpoint, keys } = subscription.toJSON();
    return PushDeviceSchema.parse({ kind: 'web', token: endpoint, keys });
}
