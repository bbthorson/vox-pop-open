import { useState, useEffect, useCallback } from 'react';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import {
    app,
    getMessaging,
    getToken,
    isFcmSupported as isSupported,
} from '@vox-pop/web-auth/lib/firebase/messaging-client';
import { toast } from 'sonner';

// VAPID key from Firebase Project Settings > Cloud Messaging > Web configuration
const VAPID_KEY = process.env.NEXT_PUBLIC_FCM_VAPID_KEY;

/**
 * Read `Notification.permission` without assuming the API exists.
 *
 * iOS Safari exposes no `Notification` global at all unless the site is
 * installed to the home screen, so a bare `Notification.permission` throws
 * `ReferenceError: Can't find variable: Notification` rather than reporting
 * 'denied'. That is not a rare edge: `fcmSupported` below starts optimistically
 * `true` and only flips false once the async `isSupported()` probe resolves, so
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

export function useNotifications() {
    const authState = useAuthState();
    const authenticatedApi = useAuthenticatedApi();
    const user = authState.status === 'signed-in' ? authState.user : null;
    const [permission, setPermission] = useState<NotificationPermission | null>(null);
    const [fcmSupported, setFcmSupported] = useState(true);
    const [isTokenStored, setIsTokenStored] = useState(false);
    const [isLoading, setIsLoading] = useState(true);

    // Check support and current permission on mount
    useEffect(() => {
        let mounted = true;

        const checkSupport = async () => {
            const supported = await isSupported();
            if (mounted) {
                setFcmSupported(supported);
                if (!supported) {
                    console.warn("FCM is not supported in this browser/context.");
                } else {
                    setPermission(readNotificationPermission());
                }
                setIsLoading(false);
            }
        };

        checkSupport();

        return () => { mounted = false; };
    }, []);

    // Check if token is already stored for this user
    const checkTokenStatus = useCallback(async () => {
        if (!user || !fcmSupported || readNotificationPermission() !== 'granted') {
            setIsTokenStored(false);
            return;
        }

        try {
            const messaging = getMessaging(app);
            const registration = await navigator.serviceWorker.getRegistration();
            const currentToken = await getToken(messaging, {
                vapidKey: VAPID_KEY,
                serviceWorkerRegistration: registration
            });

            if (currentToken) {
                // Asks the BFF rather than reading `users/{uid}/private_data/fcm`
                // through the Firestore client SDK. That read was the last thing
                // here that needed Firebase *Auth* in the browser — its rules gate
                // on `request.auth.uid` — and it is what blocked identity phase 1.
                // FCM's own `getMessaging`/`getToken` above need only
                // `firebase/app` + `firebase/messaging`, so they stay.
                const { registered } = await authenticatedApi.postData<{ registered: boolean }>(
                    '/notifications/token-status',
                    { token: currentToken },
                );
                setIsTokenStored(registered);
            } else {
                setIsTokenStored(false);
            }
        } catch (error: unknown) {
            console.error("Error checking token status:", error);
            setIsTokenStored(false);
        }
    }, [user, fcmSupported, authenticatedApi]);

    // Re-check token status whenever the auth identity changes. Called
    // unconditionally (not gated on `user`) so a sign-out transition resets
    // `isTokenStored` to false — `checkTokenStatus` already short-circuits on
    // `!user` via its own internal guard. `checkTokenStatus`'s identity tracks
    // `[user, fcmSupported]`, so this re-runs on exactly those transitions.
    useEffect(() => {
        checkTokenStatus();
    }, [checkTokenStatus]);

    const requestPermission = async () => {
        if (!fcmSupported) {
            toast.error('Push notifications are not supported on this browser.');
            return false;
        }

        if (!user) {
            toast.error('Please log in first.');
            return false;
        }

        if (!VAPID_KEY || VAPID_KEY === "YOUR_PUBLIC_VAPID_KEY_HERE") {
            console.error("VAPID_KEY is not set");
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

            if (newPermission === 'granted') {
                let registration = await navigator.serviceWorker.getRegistration();

                // If no registration is found, ensure we register the main sw.js
                if (!registration) {
                    console.log("No SW found, registering /sw.js");
                    try {
                        registration = await navigator.serviceWorker.register('/sw.js');
                    } catch (regError) {
                        console.error("Failed to register SW:", regError);
                        toast.error("Failed to register service worker.");
                        return false;
                    }
                }

                const messaging = getMessaging(app);
                const currentToken = await getToken(messaging, {
                    vapidKey: VAPID_KEY,
                    serviceWorkerRegistration: registration
                });

                if (currentToken) {
                    try {
                        await authenticatedApi.post('/notifications/register-token', { token: currentToken });
                        setIsTokenStored(true);
                        toast.success('Notifications turned on.');
                        return true;
                    } catch {
                        toast.error('Failed to register notification token.');
                        setIsTokenStored(false);
                        return false;
                    }
                } else {
                    toast.error('Could not get notification token.');
                    setIsTokenStored(false);
                    return false;
                }
            } else {
                toast('Notifications stayed off.');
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
        if (!user || !fcmSupported) return;

        try {
            const messaging = getMessaging(app);
            const registration = await navigator.serviceWorker.getRegistration();
            const currentToken = await getToken(messaging, {
                vapidKey: VAPID_KEY,
                serviceWorkerRegistration: registration
            });

            if (currentToken) {
                await authenticatedApi.post('/notifications/disable-token', { token: currentToken });

                setIsTokenStored(false);
                setPermission('default'); // Reflect that permission logic changes
                toast('Notifications turned off.');
            }
        } catch (error) {
            console.error("Error disabling notifications:", error);
            toast.error('Could not turn notifications off.', { description: (error as Error).message });
        }
    };

    return {
        permission,
        fcmSupported,
        isTokenStored,
        isLoading,
        requestPermission,
        disableNotifications
    };
}
