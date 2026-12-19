import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator } from 'react-native';
import { completeAtprotoCallback } from '@/auth/atproto-login';
import { peekSession } from '@/auth/session-store';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Text, View } from '@/tw';

/**
 * How long to wait for the deep link's params before giving up on them. They
 * normally arrive with the first render; this only covers a mount without them.
 */
const PARAMS_GRACE_MS = 1_500;

function firstParam(value: string | string[] | undefined): string | undefined {
    return Array.isArray(value) ? value[0] : value;
}

/**
 * Deep-link landing route for `voxpop://auth/callback?code=…` (and `?error=…`).
 *
 * Why this route exists:
 * 1. `expo-router` routes every incoming `voxpop://` deep link to a matching
 *    screen — without this file, completing OAuth lands on Unmatched Route.
 * 2. On Android, `WebBrowser.openAuthSessionAsync` races `AppState` `'active'`
 *    against `Linking`'s `'url'` event and often resolves `{ type: 'dismiss' }`
 *    before the deep link reaches JS. Handling the code exchange here (shared
 *    with `signInWithAtproto` via `completeAtprotoCallback`'s single-flight
 *    guard) guarantees sign-in finishes regardless of which path wins the race.
 */
export default function AuthCallback() {
    const router = useRouter();
    const colors = useThemeColors();
    const params = useLocalSearchParams<{ code?: string | string[]; error?: string | string[] }>();
    const code = firstParam(params.code);
    const error = firstParam(params.error);

    useEffect(() => {
        let active = true;

        // No params (yet). This screen used to treat that as a failed sign-in
        // and show "did not complete", even when the code arrived a moment
        // later or the in-app browser path had already signed in. Wait briefly
        // for them; if they never come, go back without an error, because
        // nothing here says the sign-in failed.
        if (!code && !error) {
            const timer = setTimeout(() => {
                if (active) router.replace(peekSession() ? '/' : '/login');
            }, PARAMS_GRACE_MS);
            return () => {
                active = false;
                clearTimeout(timer);
            };
        }

        void completeAtprotoCallback({ code, error })
            .then((result) => {
                if (!active) return;
                router.replace(result.status === 'signed-in' ? '/' : '/login');
            })
            .catch((err: unknown) => {
                if (!active) return;
                const message = err instanceof Error ? err.message : 'Sign-in failed';
                router.replace({ pathname: '/login', params: { error: message } });
            });

        return () => {
            active = false;
        };
    }, [code, error, router]);

    return (
        <View className="flex-1 items-center justify-center gap-3 bg-background p-6">
            <ActivityIndicator color={colors.primary} />
            <Text className="text-base text-muted-foreground">Finishing sign-in…</Text>
        </View>
    );
}
