import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { apiClient } from '@/lib/api-client';

/**
 * Push notifications — the device half.
 *
 * ## Why the NATIVE FCM token, not an Expo push token
 *
 * The BFF's token store decides this. `POST /notifications/register-token`
 * appends whatever string it is given to `users/{uid}/private_data/fcm.tokens`,
 * and the sender — `notifyNewReply` in
 * `apps/vox-pop-api/src/adapters/outbound/fcm/reply-notifications.ts` — sends
 * one FCM HTTP v1 message per token in that array. FCM only speaks FCM
 * registration tokens.
 *
 * So `getDevicePushTokenAsync()` (a native FCM token on Android) is the only
 * shape that works. `getExpoPushTokenAsync()` would return an
 * `ExponentPushToken[…]`, which the route would happily store — the schema is
 * `z.string().max(4096)` — and which would then fail at *send* time, per
 * message, with FCM HTTP v1's `INVALID_ARGUMENT`. The BFF prunes tokens that
 * fail that way *when another token in the same batch succeeded* (an all-failed
 * batch is read as a bad payload instead), so the visible symptom would be a
 * toggle that turns itself off days later and no notification ever arriving. Routing Expo push
 * instead would mean a second sender in the BFF; that is a server slice, not
 * this one.
 *
 * ## Why expo-notifications and not @react-native-firebase/messaging
 *
 * Both produce the same native FCM token. `expo-notifications` is already a
 * dependency and already in `app.json`'s `plugins`, so its
 * `FirebaseMessagingService` is already registered in the manifest and already
 * in the installed build; `@react-native-firebase/messaging` is NOT installed
 * (since identity phase 4 only `/app` is, and only for the FCM config this
 * feature needs — `/auth` went with the migration), and adding it would put a second
 * `FirebaseMessagingService` in the same manifest competing for the same
 * intent — the native-module twin of the two-auth-clients failure the import
 * firewall exists to prevent. `expo-notifications` also carries the pieces this
 * feature needs anyway: the runtime permission request (POST_NOTIFICATIONS on
 * Android 13+), the foreground presentation handler, the tap listener, and the
 * launched-from-a-notification response.
 *
 * **Consequence: this is a JS-only change.** `app.json` is untouched, so no
 * prebuild is required — see README § Push notifications.
 *
 * ## What is deliberately NOT here
 *
 * No notification channel is created. The server sends no `android_channel_id`,
 * so a channel declared here could never be the one a tray notification lands
 * in; it would show up in Android's per-app settings as a category that
 * receives nothing. expo-notifications' own fallback channel handles delivery.
 * When the BFF starts naming a channel, create it here to match.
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
const TOKEN_KEY = 'voxpop.push.device-token';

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

/**
 * This device's FCM registration token, or `null` if it cannot have one.
 *
 * Null is an ordinary answer, not a fault: a simulator or an emulator image
 * without Google Play Services has no FCM registration to hand out, and
 * `getDevicePushTokenAsync()` throws there rather than returning nothing. The
 * `Device.isDevice` guard catches the common case and the try/catch catches
 * the rest, so every caller can treat "no token" as "push is not available
 * here" instead of an error path.
 */
export async function getDeviceToken(): Promise<string | null> {
    if (!Device.isDevice) return null;

    try {
        const token = await Notifications.getDevicePushTokenAsync();
        // Native platforms type `data` as the token string; the web variant is
        // a PushSubscription object, which this app never sees but the union
        // still admits.
        return typeof token.data === 'string' && token.data.length > 0 ? token.data : null;
    } catch (error) {
        console.warn('[push] could not obtain a device push token', error);
        return null;
    }
}

/**
 * Put a specific token on the viewer's token list.
 *
 * Separate from {@link registerDevice} for the rotation listener's sake:
 * `addPushTokenListener` hands over the new token and is documented as unsafe
 * to call `getDevicePushTokenAsync()` from — doing so re-triggers the listener
 * and loops. So the listener registers the token it was given.
 */
export async function registerDeviceToken(token: string): Promise<void> {
    await apiClient.postData<null>('/notifications/register-token', { token });
    await AsyncStorage.setItem(TOKEN_KEY, token);
}

/**
 * Put this device on the viewer's token list.
 *
 * Returns false when there is no token to register. Idempotent server-side —
 * the route is documented as safe to call on every app start — so callers do
 * not have to track whether they have already done it this session.
 *
 * Requires a signed-in session: `apiClient` reads the bearer from
 * `auth/session-store`, so calling this signed out is a guaranteed 401.
 */
export async function registerDevice(): Promise<boolean> {
    const token = await getDeviceToken();
    if (!token) return false;

    await registerDeviceToken(token);
    return true;
}

/** Whether a token from a previous run is still believed to be registered. */
export async function hasStoredToken(): Promise<boolean> {
    return (await AsyncStorage.getItem(TOKEN_KEY)) != null;
}

/**
 * Take this device off the viewer's token list.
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
    const token = (await AsyncStorage.getItem(TOKEN_KEY)) ?? (await getDeviceToken());
    if (!token) return;

    await apiClient.postData<null>('/notifications/disable-token', { token });
    await AsyncStorage.removeItem(TOKEN_KEY);
}

export interface PushState {
    permission: PushPermissionState;
    /**
     * False when this device cannot hold an FCM registration at all — a
     * simulator, or an emulator image with no Play Services. The toggle says so
     * instead of offering a switch that can never turn on.
     */
    supported: boolean;
    /** True when the BFF currently holds this device's token. */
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
 * `token-status` is skipped when the OS permission is not granted — the answer
 * could not change what the toggle shows (it reads "off" either way), and
 * spending a request on it would burn a slot of the route's 60/min budget on
 * every visit to the Account screen.
 */
export async function readPushState(): Promise<PushState> {
    const permission = await getPermission();

    const token = await getDeviceToken();
    if (!token) return { permission, supported: false, registered: false };
    if (permission.status !== 'granted') return { permission, supported: true, registered: false };

    const { registered } = await apiClient.postData<{ registered: boolean }>(
        '/notifications/token-status',
        { token },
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
