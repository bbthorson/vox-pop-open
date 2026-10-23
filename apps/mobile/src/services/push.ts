import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { apiClient } from '@/lib/api-client';

/**
 * Push notifications — the device half.
 *
 * ## An Expo push token
 *
 * The BFF sends mobile push through Expo's push service
 * (`apps/vox-pop-api/src/adapters/outbound/push/expo-push.ts`), which fans out to
 * FCM (Android) and APNs (iOS) with credentials held by the Expo project. So the
 * device registers an `ExponentPushToken[…]` (`getExpoPushTokenAsync`), and the
 * registration route takes it with `kind: 'expo'`. The Worker holds no Google or
 * Apple key.
 *
 * `google-services.json` is still in the Android build: FCM is how Android
 * delivers, and `expo-notifications` reads its sender config from it. That is
 * Expo's dependency now, not this service's.
 *
 * ## Why expo-notifications
 *
 * It carries everything this feature needs: the Expo token, the runtime
 * permission request (POST_NOTIFICATIONS on Android 13+), the foreground
 * presentation handler, the tap listener, and the launched-from-a-notification
 * response.
 *
 * ## What is deliberately NOT here
 *
 * No notification channel is created. The server sends no `channelId`, so a
 * channel declared here could never be the one a tray notification lands in; it
 * would show up in Android's per-app settings as a category that receives
 * nothing. expo-notifications' own fallback channel handles delivery. When the
 * BFF starts naming a channel, create it here to match.
 *
 * No token-rotation listener either: an Expo push token is stable for the
 * install, unlike the native FCM token, and `usePushNotifications` re-registers
 * on every start (the route is idempotent), which covers a reinstall.
 */

/**
 * Foreground presentation, registered at module scope.
 *
 * Without a handler, expo-notifications' documented default is to **discard**
 * a notification that arrives while the app is running — so a voicemail landing
 * with the app open would refresh the inbox silently and show nothing. Module
 * scope rather than an effect for the same reason `connectDevAuthEmulator()` is
 * called there in `AuthContext`: the registration has to be in place before the
 * first event can arrive, and it is global, not per-mount.
 *
 * `shouldSetBadge` is the iOS app-icon badge and is left off — the count this
 * app cares about is the Inbox tab badge, which is derived from the inbox cache
 * (`useUnreadCount`) and moves when the listener invalidates the feed.
 */
Notifications.setNotificationHandler({
    handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
    }),
});

/**
 * The last token we successfully registered, so sign-out can deregister the
 * exact device row it created even if the token fetch fails at that moment
 * (no Play Services, airplane mode, a rolled token). Device-local, not secret —
 * a push token is an address, not a credential.
 */
// Not `voxpop.push.device-token`: installs that predate Expo push stored a native
// FCM token under that key, and reading it back as an Expo token would send a
// meaningless disable request on sign-out.
const TOKEN_KEY = 'voxpop.push.expo-token';

/** Set once the soft-ask has been answered either way. See `PushPrimer`. */
const PRIMER_KEY = 'voxpop.push.primer-seen';

export type PushPermissionStatus = 'granted' | 'denied' | 'undetermined';

export interface PushPermissionState {
    status: PushPermissionStatus;
    /**
     * False once the OS will no longer show the prompt — Android 13+ locks it
     * out after two dismissals, and iOS never re-asks. The UI has to switch
     * from "enable" to "open system settings" at that point, which is the
     * whole reason a soft-ask precedes the OS one.
     */
    canAskAgain: boolean;
}

function toPermissionState(
    response: Notifications.NotificationPermissionsStatus,
): PushPermissionState {
    // `granted` is the field to trust over `status`: on iOS a provisional
    // authorization reports `undetermined` while still being allowed to deliver.
    if (response.granted) return { status: 'granted', canAskAgain: response.canAskAgain };
    return {
        status: response.status === 'denied' ? 'denied' : 'undetermined',
        canAskAgain: response.canAskAgain,
    };
}

/** Current OS permission. Purely a read — shows no prompt. */
export async function getPermission(): Promise<PushPermissionState> {
    return toPermissionState(await Notifications.getPermissionsAsync());
}

/**
 * Show the OS permission prompt.
 *
 * Only ever called from an explicit user action — the settings toggle, or a
 * "yes" to the soft-ask on the voicemail screen. Never on launch: Android 13's
 * two-strike rule means a prompt fired before the app has earned it can
 * permanently cost the capability, and the user has no way back except the
 * system settings app.
 */
export async function requestPermission(): Promise<PushPermissionState> {
    return toPermissionState(await Notifications.requestPermissionsAsync());
}

/** The EAS project id Expo needs to mint a push token for this app. */
function easProjectId(): string | undefined {
    const fromConfig: unknown = Constants.expoConfig?.extra?.eas?.projectId;
    if (typeof fromConfig === 'string' && fromConfig) return fromConfig;
    return Constants.easConfig?.projectId;
}

/**
 * This device's Expo push token, or `null` if it cannot have one.
 *
 * Null is an ordinary answer, not a fault: a simulator, an emulator image
 * without Google Play Services, or a build with no EAS project id has no token
 * to hand out, and `getExpoPushTokenAsync()` throws there rather than returning
 * nothing. The `Device.isDevice` guard catches the common case and the
 * try/catch catches the rest, so every caller can treat "no token" as "push is
 * not available here" instead of an error path.
 */
export async function getExpoPushToken(): Promise<string | null> {
    if (!Device.isDevice) return null;

    const projectId = easProjectId();
    if (!projectId) {
        console.warn('[push] no EAS project id in the app config; cannot mint a push token');
        return null;
    }

    try {
        const token = await Notifications.getExpoPushTokenAsync({ projectId });
        return token.data.length > 0 ? token.data : null;
    } catch (error) {
        console.warn('[push] could not obtain an Expo push token', error);
        return null;
    }
}

/**
 * Put a specific token on the viewer's device list.
 *
 * Separate from {@link registerDevice} so a caller that already holds a token
 * does not fetch it again.
 */
export async function registerDeviceToken(token: string): Promise<void> {
    await apiClient.postData<null>('/notifications/register-device', { kind: 'expo', token });
    await AsyncStorage.setItem(TOKEN_KEY, token);
}

/**
 * Put this device on the viewer's device list.
 *
 * Returns false when there is no token to register. Idempotent server-side —
 * the route is documented as safe to call on every app start — so callers do
 * not have to track whether they have already done it this session.
 *
 * Requires a signed-in session: `apiClient` reads the bearer from
 * `auth/session-store`, so calling this signed out is a guaranteed 401.
 */
export async function registerDevice(): Promise<boolean> {
    const token = await getExpoPushToken();
    if (!token) return false;

    await registerDeviceToken(token);
    return true;
}

/** Whether a token from a previous run is still believed to be registered. */
export async function hasStoredToken(): Promise<boolean> {
    return (await AsyncStorage.getItem(TOKEN_KEY)) != null;
}

/**
 * Take this device off the viewer's device list.
 *
 * Prefers the stored token over a fresh fetch: at sign-out the point is to
 * remove the row we created, and a token that has rolled since would deregister
 * an address the server does not have while leaving the real one behind — the
 * bug where a signed-out phone keeps buzzing for someone else's replies.
 *
 * Leaves the OS permission alone. Turning the toggle off means "stop sending",
 * not "revoke the grant" — and an app cannot rescind a notification permission
 * anyway, so pretending otherwise would strand the user in the system settings
 * app to turn it back on.
 */
export async function disableDevice(): Promise<void> {
    const token = (await AsyncStorage.getItem(TOKEN_KEY)) ?? (await getExpoPushToken());
    if (!token) return;

    await apiClient.postData<null>('/notifications/disable-device', { kind: 'expo', token });
    await AsyncStorage.removeItem(TOKEN_KEY);
}

export interface PushState {
    permission: PushPermissionState;
    /**
     * False when this device cannot hold a push token at all — a
     * simulator, or an emulator image with no Play Services. The toggle says so
     * instead of offering a switch that can never turn on.
     */
    supported: boolean;
    /** True when the BFF currently holds this device. */
    registered: boolean;
}

/**
 * Everything the notifications toggle renders from, in one round trip.
 *
 * Registration is read from the SERVER rather than a local flag: tokens are
 * pruned server-side when a send fails, a reinstall mints a new token while the
 * old one is still on the list, and the same account may be signed in on the
 * web dashboard and another phone. A local boolean would drift from all three.
 *
 * `device-status` is skipped when the OS permission is not granted — the answer
 * could not change what the toggle shows (it reads "off" either way), and
 * spending a request on it would burn a slot of the route's 60/min budget on
 * every visit to the Account screen.
 */
export async function readPushState(): Promise<PushState> {
    const permission = await getPermission();

    const token = await getExpoPushToken();
    if (!token) return { permission, supported: false, registered: false };
    if (permission.status !== 'granted') return { permission, supported: true, registered: false };

    const { registered } = await apiClient.postData<{ registered: boolean }>(
        '/notifications/device-status',
        { kind: 'expo', token },
    );
    return { permission, supported: true, registered };
}

/** Whether the soft-ask has already been shown and answered on this device. */
export async function hasSeenPrimer(): Promise<boolean> {
    return (await AsyncStorage.getItem(PRIMER_KEY)) != null;
}

/**
 * Record that the soft-ask has been answered — for either answer.
 *
 * "Not now" is recorded as firmly as "yes" on purpose. The offer costs the user
 * a dialog they did not ask for, and re-showing it after every voicemail is the
 * behaviour that teaches people to dismiss dialogs without reading them. The
 * settings toggle stays available, which is where a change of mind belongs.
 */
export async function markPrimerSeen(): Promise<void> {
    await AsyncStorage.setItem(PRIMER_KEY, String(Date.now()));
}
