import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { LogBox } from 'react-native';
import { AppProviders } from '@/providers/AppProviders';
// Side-effect import: this is what registers the compiled stylesheet with
// react-native-css. Without it every `className` in the app resolves to nothing.
import '@/styles/global.css';

// Maestro E2E runs (`.maestro/`, `.github/workflows/mobile-e2e.yml`) set
// EXPO_PUBLIC_E2E=true. LogBox's dev-mode error toast sits over the bottom of the
// screen, where Skip setup, the tab bar and Newer/Older are, and a tap meant for
// one of those opens the full-screen log instead. Only the on-screen UI goes:
// the errors still print to Metro's log. Never in a production bundle.
if (__DEV__ && process.env.EXPO_PUBLIC_E2E === 'true') {
    LogBox.ignoreAllLogs();
}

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
                <Stack.Screen name="auth/callback" />
                {/* First run. Entered from `index` when the gate says the
                    account still needs setup; it declares its own
                    `headerShown`/`gestureEnabled` — see onboarding.tsx. */}
                <Stack.Screen name="onboarding" />
                <Stack.Screen name="(tabs)" />
                {/* Composing a prompt is a task you finish or abandon, not a
                    place in the app — so it is a modal rather than a push. The
                    screen sets its own header (it needs a Cancel button and has
                    to disable the dismiss gesture mid-publish); this entry is
                    only here for the presentation. */}
                <Stack.Screen name="prompts/new" options={{ presentation: 'modal' }} />
                {/* Per-prompt performance, pushed from a Prompts-tab row. Sets
                    its own header, like the reply detail. */}
                <Stack.Screen name="prompts/[id]" />
                {/* Pushed from the gear in the tab header. Sets its own
                    `headerShown` — see the note in settings.tsx. */}
                <Stack.Screen name="settings" />
                {/* One screen per settings section. `app/settings/` has no
                    `_layout.tsx` on purpose: a nested navigator would add a
                    second header to stack against this one, and the sections
                    are siblings of the hub rather than children of a tab. */}
                <Stack.Screen name="settings/[segment]" />
                {/* Pushed from the settings hub when a write is stuck. A
                    sibling of the hub rather than a settings section: the
                    section registry is shared with apps/web, and unsaved local
                    writes are a thing only a local-first client can have. */}
                <Stack.Screen name="sync" />
            </Stack>
        </AppProviders>
    );
}
