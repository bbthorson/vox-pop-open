import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { AppProviders } from '@/providers/AppProviders';
// Side-effect import: this is what registers the compiled stylesheet with
// react-native-css. Without it every `className` in the app resolves to nothing.
import '@/styles/global.css';

/**
 * Root layout — wraps the whole app in the provider stack (DB, React Query,
 * auth) and declares the top-level navigator. Auth-gated redirects happen in
 * `app/index.tsx`; this file only sets up the tree.
 */
export default function RootLayout() {
    return (
        <AppProviders>
            {/* "auto" follows the OS scheme, matching app.json's
                `userInterfaceStyle: "automatic"` and the dark palette in tokens.css. */}
            <StatusBar style="auto" />
            <Stack screenOptions={{ headerShown: false }}>
                <Stack.Screen name="index" />
                <Stack.Screen name="login" />
                <Stack.Screen name="(tabs)" />
                {/* Pushed from the gear in the tab header. Sets its own
                    `headerShown` — see the note in settings.tsx. */}
                <Stack.Screen name="settings" />
            </Stack>
        </AppProviders>
    );
}
