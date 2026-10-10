import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { useCallback, useEffect } from 'react';
import { Linking } from 'react-native';
import { useAuth } from '@/auth/AuthContext';
import { toast } from '@/components/Toast';
import { queryKeys } from '@/lib/query-keys';
import * as push from '@/services/push';
import { replyHrefFromPushData } from '@/services/push-payload';

/**
 * Push notification hooks — registration, delivery, and the settings toggle.
 *
 * The device mechanics live in `services/push.ts`; this file is where they meet
 * the session, the router, and the React Query cache. See that module for why
 * this app registers a native FCM token rather than an Expo push token.
 */

/**
 * A notification's raw Firebase payload, when there is one.
 *
 * expo-notifications normalizes the FCM `data` map onto
 * `request.content.data`, but on Android the copy on the trigger is sometimes
 * the populated one — notably when the app is launched by tapping a tray
 * notification rather than receiving it in the foreground. Reading both and
 * letting `replyHrefFromPushData` take the first usable one costs nothing and
 * removes a class of "the tap did nothing" bug that only reproduces from a
 * cold start.
 */
function remoteMessageData(notification: Notifications.Notification): unknown {
    const trigger = notification.request.trigger;
    // `NotificationTrigger` is a wide union — a scheduled trigger can be a bare
    // date or a `{ channelId }` object with no discriminant at all — so the
    // `in` check is what makes `type` readable before it can be compared. No
    // cast: this narrows to `PushNotificationTrigger` on its own.
    if (trigger == null || typeof trigger !== 'object' || !('type' in trigger)) return undefined;
    return trigger.type === 'push' ? trigger.remoteMessage?.data : undefined;
}

/**
 * App-wide push wiring: keep the server's token list honest, and react to
 * notifications as they arrive. Mounted once, by `PushNotificationsGate`.
 *
 * Deliberately does NOT request permission. Asking on launch is how Android
 * 13's two-strike rule turns a capability the user might have wanted into one
 * they can only restore from the system settings app — so the ask lives at the
 * two moments that earn it (the soft-ask after playing a voicemail, and the
 * Account toggle) and this hook only acts on a decision already made.
 */
export function usePushNotifications(): void {
    const { user } = useAuth();
    const uid = user?.uid ?? null;
    const queryClient = useQueryClient();
    const router = useRouter();

    /**
     * A new voicemail has to reach the Inbox tab badge, which counts
     * `is_unread` over the cached feed rows (`useUnreadCount`). Invalidating
     * the inbox subtree refetches whatever feed queries are mounted, which
     * writes the new row into SQLite and moves the badge.
     *
     * The roster moves too — the caller's reply count and last-reply date, or a
     * whole new person — and unlike the inbox nothing else refreshes it, so the
     * Relationships tab would otherwise sit on the pre-voicemail list.
     */
    const refreshInbox = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.inbox.all });
        void queryClient.invalidateQueries({ queryKey: queryKeys.people.list() });
    }, [queryClient]);

    /**
     * Reconcile this device's registration with the OS on every sign-in.
     *
     * Both directions matter. Granted-but-unregistered is the ordinary case —
     * a fresh install, a reinstall with a new token, or a token that rolled
     * while the app was closed — and the route is idempotent, so re-registering
     * costs one request. Registered-but-no-longer-granted is the case a client
     * that only ever registers would miss: notifications turned off in the
     * system settings leave the server sending to a token whose messages the OS
     * drops, forever. Deregistering is the honest response, and it is also what
     * makes the toggle's "off" true on both sides.
     */
    useEffect(() => {
        if (!uid) return;
        let cancelled = false;

        void (async () => {
            try {
                const { status } = await push.getPermission();
                if (cancelled) return;

                if (status === 'granted') {
                    await push.registerDevice();
                } else if (await push.hasStoredToken()) {
                    await push.disableDevice();
                }
                if (cancelled) return;
                void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
            } catch (error) {
                // Best-effort by design: a failed sync means the user might miss
                // a push, which is not worth a toast on an app they just opened.
                // The next launch retries, and the Account toggle shows the real
                // state whenever they look.
                console.warn('[push] could not sync device registration', error);
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [uid, queryClient]);

    /**
     * Tokens can roll while the app is running, which silently invalidates the
     * one on the server. The listener registers the replacement immediately —
     * with the token it was handed, never by asking for it again (that
     * re-triggers the listener and loops).
     */
    useEffect(() => {
        if (!uid) return;

        const subscription = Notifications.addPushTokenListener((token) => {
            if (typeof token.data !== 'string' || token.data.length === 0) return;
            push.registerDeviceToken(token.data).catch((error) => {
                console.warn('[push] could not register a rolled token', error);
            });
        });

        return () => subscription.remove();
    }, [uid]);

    /** A voicemail landing while the app is open still has to move the badge. */
    useEffect(() => {
        const subscription = Notifications.addNotificationReceivedListener(refreshInbox);
        return () => subscription.remove();
    }, [refreshInbox]);

    /**
     * Tapping a notification opens the voicemail it is about.
     *
     * `useLastNotificationResponse` is the single navigation source rather than
     * pairing it with `addNotificationResponseReceivedListener`: it covers both
     * a warm tap and the response that LAUNCHED the app, and running both would
     * push the same route onto the stack twice. Clearing the response after
     * handling it is what stops a remount from re-navigating.
     *
     * Held until someone is signed in — the detail route sits behind the auth
     * gate, so a tap while signed out is deliberately left pending and replays
     * the moment sign-in completes, landing the user on the voicemail they were
     * reaching for.
     *
     * No navigator-readiness gate is needed even though this hook is mounted
     * outside the `<Stack>`: expo-router's imperative `push` appends to
     * `routingQueue`, which is drained once the root navigator mounts. (The
     * usual `useRootNavigationState()` guard would be actively wrong here — it
     * calls React Navigation's `useNavigation()`, which throws outside a
     * navigator, which is exactly where this component sits.)
     */
    const lastResponse = Notifications.useLastNotificationResponse();

    useEffect(() => {
        if (!lastResponse || !uid) return;

        const { notification } = lastResponse;
        const href = replyHrefFromPushData(
            notification.request.content.data,
            remoteMessageData(notification),
        );

        Notifications.clearLastNotificationResponse();

        // The tapped voicemail may not be in the local cache at all — it arrived
        // while the app was killed — so refresh before the detail screen reads it.
        refreshInbox();
        if (href) router.push(href);
    }, [lastResponse, uid, refreshInbox, router]);
}

export interface PushSettings {
    /** True until the first read of OS permission + server registration lands. */
    isLoading: boolean;
    /** False on a device that cannot hold an FCM registration (simulator, no Play Services). */
    isSupported: boolean;
    /** The switch's position: granted by the OS *and* registered with the BFF. */
    isEnabled: boolean;
    /**
     * True once the OS will no longer show its prompt. The switch cannot help
     * from here — the only way back is the system settings app.
     */
    isBlocked: boolean;
    isBusy: boolean;
    enable: () => void;
    disable: () => void;
    /** Opens this app's page in the OS settings, for the blocked case. */
    openSystemSettings: () => void;
}

/**
 * The Account screen's notifications toggle.
 *
 * Reads its state from the server (`token-status`) rather than a local flag —
 * see `readPushState` for why — and gates every write behind a real user
 * action, so this hook never causes a permission prompt on its own.
 */
export function usePushSettings(): PushSettings {
    const { user } = useAuth();
    const queryClient = useQueryClient();

    const state = useQuery({
        queryKey: queryKeys.notifications.push(),
        queryFn: () => push.readPushState(),
        // Same auth gate as the other BFF-backed queries: `token-status` is
        // `requireAuth`-ed, so firing it before the session store restores the session
        // spends a 401 and both retries.
        enabled: user != null,
        // The OS permission can change while the app is backgrounded (system
        // settings), and this screen is exactly where that would show.
        refetchOnMount: 'always',
    });

    const refresh = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
    }, [queryClient]);

    const enable = useMutation({
        mutationFn: async () => {
            let permission = await push.getPermission();

            if (permission.status !== 'granted') {
                if (!permission.canAskAgain) return 'blocked' as const;
                permission = await push.requestPermission();
            }
            if (permission.status !== 'granted') return 'denied' as const;

            return (await push.registerDevice()) ? ('on' as const) : ('unsupported' as const);
        },
        onSuccess: (result) => {
            if (result === 'on') toast.success('Notifications on.');
            else if (result === 'blocked') {
                toast.message('Notifications are off for Vox Pop in your system settings.');
            } else if (result === 'denied') toast.message('Notifications stay off.');
            else toast.error("This device can't receive push notifications.");
        },
        onError: (error) => {
            toast.error(error instanceof Error ? error.message : 'Could not turn notifications on.');
        },
        onSettled: refresh,
    });

    const disable = useMutation({
        mutationFn: () => push.disableDevice(),
        onSuccess: () => toast.message('Notifications off.'),
        onError: (error) => {
            toast.error(
                error instanceof Error ? error.message : 'Could not turn notifications off.',
            );
        },
        onSettled: refresh,
    });

    const permission = state.data?.permission;

    return {
        isLoading: state.isLoading,
        // Optimistic while unknown: a device is assumed capable until a token
        // fetch says otherwise, so the row does not flash "unsupported" on the
        // one frame before the first read lands.
        isSupported: state.data?.supported ?? true,
        isEnabled: permission?.status === 'granted' && (state.data?.registered ?? false),
        isBlocked: permission != null && permission.status !== 'granted' && !permission.canAskAgain,
        isBusy: enable.isPending || disable.isPending,
        enable: () => enable.mutate(),
        disable: () => disable.mutate(),
        openSystemSettings: () => {
            void Linking.openSettings();
        },
    };
}
