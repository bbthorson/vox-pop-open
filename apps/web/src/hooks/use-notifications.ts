import { useState, useEffect, useCallback } from 'react';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { toast } from 'sonner';
import {
    VAPID_PUBLIC_KEY,
    getCurrentSubscription,
    hasMatchingApplicationServerKey,
    isWebPushSupported,
    subscribeToPush,
    toPushDevice,
} from '@/lib/push/web-push-client';

/**
 * Read `Notification.permission` without assuming the API exists.
 *
 * iOS Safari exposes no `Notification` global at all unless the site is
 * installed to the home screen, so a bare `Notification.permission` throws
 * `ReferenceError: Can't find variable: Notification` rather than reporting
 * 'denied'. That is not a rare edge: `pushSupported` below starts optimistically
 * `true` and only flips false once the mount effect has probed the browser, so
 * every load on mobile Safari runs at least one pass with the guard open and
 * the API absent.
 *
 * Returns null when the API is unavailable, which every caller treats as
 * "not granted" — the same answer it would have given, minus the throw.
 */
function readNotificationPermission(): NotificationPermission | null {
    if (typeof window === 'undefined' || !('Notification' in window)) return null;
    try {
        return Notification.permission;
    } catch {
        // Belt-and-braces for the hardened/privacy browsers that keep the
        // property present but make reading it throw. Absence is the common
        // case and the `in` check above covers it; this covers the rest.
        return null;
    }
}

/**
 * Browser push notifications for the signed-in viewer: Web Push (VAPID) through
 * the service worker. The subscription is registered with the BFF, which sends
 * to it when a reply arrives (`/notifications/register-device`).
 */
export function useNotifications() {
    const authState = useAuthState();
    const authenticatedApi = useAuthenticatedApi();
    const user = authState.status === 'signed-in' ? authState.user : null;
    const [permission, setPermission] = useState<NotificationPermission | null>(null);
    const [pushSupported, setPushSupported] = useState(true);
    const [isTokenStored, setIsTokenStored] = useState(false);
    const [isLoading, setIsLoading] = useState(true);

    // Check support and current permission on mount
    useEffect(() => {
        const supported = isWebPushSupported();
        // Browser capabilities, which the server render cannot see, so they
        // are read after hydration rather than as initial state.
        // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing from browser APIs after hydration
        setPushSupported(supported);
        if (supported) {
            setPermission(readNotificationPermission());
        } else {
            console.warn('Web Push is not supported in this browser/context.');
        }
        setIsLoading(false);
    }, []);

    // Is this browser's subscription already registered for this user? Asked
    // only when it could be; the other cases are derived into `tokenStored`
    // below. Returns the answer rather than storing it, so the effect sets state
    // from a promise callback, never synchronously in its body.
    const fetchTokenStatus = useCallback(async (): Promise<boolean | null> => {
        if (!user || !pushSupported || readNotificationPermission() !== 'granted') return null;

        try {
            const subscription = await getCurrentSubscription();
            if (!subscription) return false;
            // A subscription bound to a previous VAPID key (e.g. pre-2026-10
            // Firebase/FCM) will be rejected by the push service; treat it as
            // unregistered so the user can re-enable and replace it.
            if (VAPID_PUBLIC_KEY && !hasMatchingApplicationServerKey(subscription, VAPID_PUBLIC_KEY)) {
                return false;
            }
            // Whether it is registered is the BFF's to answer (it owns the
            // stored devices).
            const { registered } = await authenticatedApi.postData<{ registered: boolean }>(
                '/notifications/device-status',
                { kind: 'web', token: subscription.endpoint },
            );
            return registered;
        } catch (error: unknown) {
            console.error('Error checking push registration:', error);
            return false;
        }
    }, [user, pushSupported, authenticatedApi]);

    // Re-check whenever the auth identity changes. A sign-out needs no reset
    // here: `tokenStored` is false whenever there is no user.
    useEffect(() => {
        let live = true;
        void fetchTokenStatus().then((registered) => {
            if (live && registered !== null) setIsTokenStored(registered);
        });
        return () => {
            live = false;
        };
    }, [fetchTokenStatus]);

    const tokenStored = isTokenStored && !!user && pushSupported && permission === 'granted';

    const requestPermission = async () => {
        if (!pushSupported) {
            toast.error('Push notifications are not supported on this browser.');
            return false;
        }

        if (!user) {
            toast.error('Please log in first.');
            return false;
        }

        if (!VAPID_PUBLIC_KEY) {
            console.error('NEXT_PUBLIC_VAPID_PUBLIC_KEY is not set');
            toast.error('Notification configuration missing.');
            return false;
        }

        if (readNotificationPermission() === null) {
            toast.error('Push notifications are not supported on this browser.');
            return false;
        }

        try {
            const newPermission = await Notification.requestPermission();
            setPermission(newPermission);

            if (newPermission !== 'granted') {
                toast('Notifications stayed off.');
                setIsTokenStored(false);
                return false;
            }

            let subscription: PushSubscription;
            try {
                subscription = await subscribeToPush(VAPID_PUBLIC_KEY);
            } catch (subscribeError) {
                console.error('Failed to subscribe to push:', subscribeError);
                toast.error('Could not get a notification subscription.');
                setIsTokenStored(false);
                return false;
            }

            try {
                await authenticatedApi.post('/notifications/register-device', toPushDevice(subscription));
                setIsTokenStored(true);
                toast.success('Notifications turned on.');
                return true;
            } catch {
                toast.error('Failed to register this browser for notifications.');
                setIsTokenStored(false);
                return false;
            }
        } catch (error) {
            console.error('Error requesting permission:', error);
            toast.error('Could not enable notifications.');
            setIsTokenStored(false);
            return false;
        }
    };

    const disableNotifications = async () => {
        if (!user || !pushSupported) return;

        try {
            const subscription = await getCurrentSubscription();
            if (subscription) {
                await authenticatedApi.post('/notifications/disable-device', {
                    kind: 'web',
                    token: subscription.endpoint,
                });
                // Drop the browser's side too, so the push service stops holding
                // messages for an endpoint nothing will read.
                await subscription.unsubscribe();
            }

            setIsTokenStored(false);
            setPermission(readNotificationPermission());
            toast('Notifications turned off.');
        } catch (error) {
            console.error('Error disabling notifications:', error);
            toast.error('Could not turn notifications off.', { description: (error as Error).message });
        }
    };

    return {
        permission,
        pushSupported,
        isTokenStored: tokenStored,
        isLoading,
        requestPermission,
        disableNotifications,
    };
}
