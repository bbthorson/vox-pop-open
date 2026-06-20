import { useState, useEffect, useCallback } from 'react';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import {
    db,
    app,
    getMessaging,
    getToken,
    isFcmSupported as isSupported,
    doc,
    getDoc,
    firebaseConfig,
} from '@vox-pop/web-auth/lib/firebase/client';
import { toast } from 'sonner';

// VAPID key from Firebase Project Settings > Cloud Messaging > Web configuration
const VAPID_KEY = process.env.NEXT_PUBLIC_FCM_VAPID_KEY;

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
                } else if (typeof window !== 'undefined' && 'Notification' in window) {
                    setPermission(Notification.permission);
                }
                setIsLoading(false);
            }
        };

        checkSupport();

        return () => { mounted = false; };
    }, []);

    // Check if token is already stored for this user
    const checkTokenStatus = useCallback(async () => {
        if (!user || !fcmSupported || Notification.permission !== 'granted') {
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
                // Use private subcollection for security
                const fcmDocRef = doc(db, 'users', user.uid, 'private_data', 'fcm');
                const fcmDocSnap = await getDoc(fcmDocRef);
                if (fcmDocSnap.exists()) {
                    const tokens = fcmDocSnap.data().tokens || [];
                    setIsTokenStored(tokens.includes(currentToken));
                } else {
                    setIsTokenStored(false);
                }
            } else {
                setIsTokenStored(false);
            }
        } catch (error: unknown) {
            console.error("Error checking token status:", error);

            // Detailed diagnostic for missing permissions
            const err = error as { code?: string; message?: string };
            if (err?.code === 'permission-denied' || err?.message?.includes('Missing or insufficient permissions')) {
                // The AuthPort collapses the previously-racing identity signals
                // (`user` / `authService.currentUser`) into one canonical state,
                // so the old hook-uid-vs-Firebase-uid comparison is obsolete.
                console.error("[useNotifications] Permission Denied Diagnostic:", {
                    hookUserUid: user?.uid,
                    configProjectId: firebaseConfig?.projectId,
                    envProjectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
                    isEmulators: window.EMULATORS_STARTED
                });
            }

            setIsTokenStored(false);
        }
    }, [user, fcmSupported]);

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
                        toast.success('Notifications Enabled!');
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
                toast('Notifications Denied');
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
                toast('Notifications Disabled');
            }
        } catch (error) {
            console.error("Error disabling notifications:", error);
            toast.error('Error Disabling', { description: (error as Error).message });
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
