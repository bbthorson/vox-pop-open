import * as Notifications from 'expo-notifications';

Notifications.setNotificationHandler({
    handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: true,
        shouldShowBanner: true,
        shouldShowList: true,
    }),
});

/**
 * Push-notification token registration is a UI/UX layer concern, not an
 * open-core primitive — it doesn't fit the "audio prompts + replies"
 * scope of @vox-pop/core-api. The `/notifications/*` endpoints were
 * moved out of core-api; this stub stays so the existing call sites
 * don't break while the mobile app is being rewritten. Once the mobile
 * rewrite chooses a push strategy (Expo Push API direct, or talking to
 * a hosted-product backend that owns user-token mapping), wire it in
 * here.
 */
export const notificationService = {
    async registerForPushNotifications(): Promise<void> {
        // No-op: mobile push registration is not wired during the rewrite.
    },

    async unregisterPushNotifications(): Promise<void> {
        // No-op: mobile push registration is not wired during the rewrite.
    },
};
