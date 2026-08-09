import { Redirect } from 'expo-router';
import { ActivityIndicator } from 'react-native';
import { useAuth } from '@/auth/AuthContext';
import { useOnboardingGate } from '@/hooks/use-onboarding';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { View } from '@/tw';

/**
 * Entry gate: resolve who this is, then route.
 *
 *   not signed in            → /login
 *   signed in, needs setup   → /onboarding
 *   signed in, ready         → /(tabs)/inbox
 *
 * **The gate holds until it knows.** It used to redirect as soon as auth
 * resolved; a needs-onboarding check has to wait for `GET /users/me` as well,
 * and the tempting shape — redirect to the inbox now, bounce to onboarding when
 * the profile lands — is exactly the flash this is written to avoid. So
 * `pending` renders the spinner and nothing navigates until the answer is real.
 * `useOnboardingGate` folds both waits into that one state.
 *
 * It also declines to trap anyone. A profile read that *fails* (offline, or a
 * BFF blip) resolves to `ready` rather than `onboarding`, because the inbox is
 * cache-first and renders without a network while onboarding's first step
 * cannot complete without one — see the note in `use-onboarding.ts`.
 */
export default function Index() {
    const { user, initializing } = useAuth();
    const gate = useOnboardingGate();
    // ActivityIndicator takes a color string, not a className, so this is one of
    // the few places that reads the generated palette directly.
    const colors = useThemeColors();

    if (initializing) {
        return <Splash color={colors.primary} />;
    }

    if (!user) {
        return <Redirect href="/login" />;
    }

    // Signed in, but the profile that decides the destination is still in
    // flight. Same splash as above, deliberately — this is one wait to the
    // user, not two.
    if (gate === 'pending') {
        return <Splash color={colors.primary} />;
    }

    // Lands on Inbox, matching the web dashboard's default tab — the first
    // question either surface answers is "who called?".
    return <Redirect href={gate === 'onboarding' ? '/onboarding' : '/(tabs)/inbox'} />;
}

function Splash({ color }: { color: string }) {
    return (
        <View className="flex-1 items-center justify-center bg-background">
            <ActivityIndicator color={color} />
        </View>
    );
}
