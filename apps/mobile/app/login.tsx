import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { signInWithAtproto } from '@/auth/atproto-login';
import { devLogin } from '@/auth/dev-login';
import { Button } from '@/components/Button';
import { Separator } from '@/components/Separator';
import { DEV_LOGIN_CONFIGURED } from '@/config/dev';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable, Text, TextInput, View } from '@/tw';

/**
 * Sign-in screen.
 *
 * **AT Protocol OAuth is the only sign-in method.** The Phase-0 scaffold
 * shipped phone-first, then inverted to AT-Proto-primary with phone OTP behind
 * a `__DEV__` disclosure (the 2026-07-31 entry in
 * `specs/future/mobile-app.md` § 12); phone sign-in has now been removed
 * entirely.
 *
 * A number is still what missed-call forwarding is keyed on, what the discovery
 * directory hashes, and what ties a voicemail to a later reply — an account
 * acquires one afterwards, from Settings (`LinkPhoneCard` → `linkPhone` on
 * AuthContext), which now runs on the BFF's Twilio Verify endpoints.
 *
 * The discovery-directory opt-in is a SEPARATE consent surfaced at
 * verification (spec § 7) — do not enrol silently.
 */
export default function Login() {
    const router = useRouter();
    const params = useLocalSearchParams<{ error?: string | string[] }>();
    const callbackError = Array.isArray(params.error) ? params.error[0] : params.error;
    // `placeholderTextColor` and ActivityIndicator's `color` take color strings,
    // not classNames — the two props on this screen that read the palette in JS.
    const colors = useThemeColors();

    const [handle, setHandle] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const displayedError = error ?? callbackError ?? null;

    /**
     * Every sign-in path lands here. `router.replace` is explicit rather than
     * left to the auth listener: `index.tsx` is the gate that routes on auth
     * state, but it already redirected us here and unmounted, so the listener
     * firing does not bring it back.
     *
     * It replaces to the **gate**, not to the inbox. A brand-new account is
     * signed in for the first time at exactly this moment, and going straight
     * to the tabs would step over the needs-onboarding check — which is to say
     * the one user the flow exists for would be the one user who never sees it.
     */
    function onSignedIn() {
        router.replace('/');
    }

    async function run(action: () => Promise<void>) {
        setBusy(true);
        setError(null);
        if (callbackError) router.setParams({ error: undefined });
        try {
            await action();
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Sign-in failed');
        } finally {
            setBusy(false);
        }
    }

    const onBlueskySignIn = () =>
        run(async () => {
            const result = await signInWithAtproto(handle);
            // A cancelled browser session is an ordinary outcome — the user
            // backed out. Say nothing and leave them on the form.
            if (result.status === 'signed-in') onSignedIn();
        });

    const onDevLogin = () =>
        run(async () => {
            await devLogin();
            onSignedIn();
        });

    const inputClassName = 'rounded-xl border border-border p-4 text-lg text-foreground';

    return (
        <View className="flex-1 justify-center gap-4 bg-background p-6">
            <Text className="text-3xl font-bold text-foreground">Vox Pop</Text>
            <Text className="text-base text-muted-foreground">Sign in with your Bluesky handle</Text>

            <TextInput
                className={inputClassName}
                value={handle}
                onChangeText={setHandle}
                placeholder="you.bsky.social"
                placeholderTextColor={colors.mutedForeground}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                textContentType="username"
                autoFocus
            />

            {displayedError ? <Text className="text-sm text-destructive">{displayedError}</Text> : null}

            <Pressable
                accessibilityRole="button"
                className="items-center rounded-xl bg-primary p-4 disabled:opacity-60"
                disabled={busy || handle.trim().length === 0}
                onPress={onBlueskySignIn}
                testID="bluesky-login-button"
            >
                {busy ? (
                    <ActivityIndicator color={colors.primaryForeground} />
                ) : (
                    <Text className="text-lg font-semibold text-primary-foreground">
                        Continue with Bluesky
                    </Text>
                )}
            </Pressable>

            <Text className="text-center text-xs text-muted-foreground">
                Opens Bluesky to authorize. You&apos;ll add a phone number later so calls can reach
                you.
            </Text>

            {/*
              * Dev-only. `__DEV__` is a Metro build-time constant, so this whole
              * branch — and the transitive `devLogin` import — is eliminated from
              * a production bundle.
              *
              * The phone-OTP disclosure that used to live here is gone.
              * Adding a number is a Settings action now
              * (`LinkPhoneCard`), not an alternative way to sign in.
              */}
            {__DEV__ && DEV_LOGIN_CONFIGURED ? (
                <View className="mt-2 gap-3">
                    <Separator />
                    <Button
                        variant="outline"
                        onPress={onDevLogin}
                        disabled={busy}
                        testID="dev-login-button"
                    >
                        Dev login (devtester)
                    </Button>
                    <Text className="text-center text-xs text-muted-foreground">
                        Signs in as the seeded dev user against the local emulator.
                    </Text>
                </View>
            ) : null}
        </View>
    );
}
