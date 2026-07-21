import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { AppProviders } from '@/providers/AppProviders';

/**
 * Root layout — wraps the whole app in the provider stack (DB, React Query,
 * auth) and declares the top-level navigator. Auth-gated redirects happen in
 * `app/index.tsx`; this file only sets up the tree.
 */
export default function RootLayout() {
    return (
        <AppProviders>
            <StatusBar style="dark" />
            <Stack screenOptions={{ headerShown: false }}>
                <Stack.Screen name="index" />
                <Stack.Screen name="login" />
                <Stack.Screen name="(tabs)" />
            </Stack>
        </AppProviders>
    );
}
