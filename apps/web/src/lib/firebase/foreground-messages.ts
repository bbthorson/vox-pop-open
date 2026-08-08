import { toast } from 'sonner';
import { app, getMessaging, isFcmSupported, onMessage } from '@vox-pop/web-auth/lib/firebase/messaging-client';

/**
 * Cache the async FCM support probe so cross-group remounts of
 * `NotificationManager` don't re-run it. The probe was the wasteful part of
 * the churn this addresses (docs/tech-debt.md → "NotificationManager re-mounts
 * on cross-group navigation"): `messaging` itself is already a module
 * singleton in `client.ts`, and the `onMessage` subscription is cheap.
 *
 * The subscription stays tied to the caller's lifecycle (see
 * `registerForegroundMessageListener`) so it is torn down on unmount / sign-out
 * — leaving it attached across a sign-out could surface another user's
 * notification toast on a shared browser.
 */
let fcmSupportedPromise: Promise<boolean> | null = null;

function getFcmSupported(): Promise<boolean> {
  if (!fcmSupportedPromise) {
    fcmSupportedPromise = isFcmSupported();
  }
  return fcmSupportedPromise;
}

/**
 * Subscribe to FCM foreground messages, showing a toast for each. Returns an
 * unsubscribe function — call it on unmount / sign-out. Safe to call on every
 * mount: the support probe is cached (instant on remounts) and the
 * subscription is cheap and scoped to this call.
 */
export function registerForegroundMessageListener(): () => void {
  let active = true;
  let unsubscribe: (() => void) | null = null;

  getFcmSupported().then((supported) => {
    if (!supported) {
      console.warn('FCM is not supported in this browser/context.');
      return;
    }
    // Bail if the caller already unsubscribed before the probe resolved.
    if (!active) return;
    try {
      const messaging = getMessaging(app);
      unsubscribe = onMessage(messaging, (payload) => {
        console.log('Message received in foreground. ', payload);
        toast(payload.notification?.title || 'New Message', {
          description: payload.notification?.body || 'You have a new audio message.',
        });
      });
    } catch (e) {
      console.error('Failed to initialize foreground message listener', e);
    }
  });

  return () => {
    active = false;
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  };
}

/** Test-only: reset the cached support probe so each test starts from a clean slate. */
export function __resetForegroundMessageListenerForTests(): void {
  fcmSupportedPromise = null;
}
