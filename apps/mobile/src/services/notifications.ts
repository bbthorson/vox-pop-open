import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import { Platform } from 'react-native';
import { apiClient } from '../lib/api-client';

Notifications.setNotificationHandler({
    handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: true,
        shouldShowBanner: true,
        shouldShowList: true,
    }),
});

async function getExpoPushToken(): Promise<string | null> {
    if (!Device.isDevice) {
        console.error('Push notifications require a physical device');
        return null;
    }

    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;

    if (existingStatus !== 'granted') {
        const { status } = await Notifications.requestPermissionsAsync();
        finalStatus = status;
    }

    if (finalStatus !== 'granted') {
        return null;
    }

    if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync('default', {
            name: 'default',
            importance: Notifications.AndroidImportance.MAX,
        });
    }

    const tokenData = await Notifications.getExpoPushTokenAsync({
        projectId: '01041414-ac1a-4f37-9170-0ea84c58470e',
    });
    return tokenData.data;
}

let registeredToken: string | null = null;

export const notificationService = {
    async registerForPushNotifications(): Promise<void> {
        try {
            const token = await getExpoPushToken();
            if (!token) return;
            await apiClient.post('/notifications/register-token', { token });
            registeredToken = token;
        } catch (err) {
            console.error('Failed to register push token', err);
        }
    },

    async unregisterPushNotifications(): Promise<void> {
        try {
            if (!registeredToken) return;
            await apiClient.post('/notifications/disable-token', { token: registeredToken });
            registeredToken = null;
        } catch (err) {
            console.error('Failed to unregister push token', err);
        }
    },
};
