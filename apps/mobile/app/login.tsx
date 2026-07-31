import type { FirebaseAuthTypes } from '@react-native-firebase/auth';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { useAuth } from '@/auth/AuthContext';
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
 * **AT Protocol is the primary path**; phone OTP sits behind a `__DEV__`
 * disclosure. That inverts what the Phase-0 scaffold shipped, and it is a
 * decision rather than a code detail — see the 2026-07-31 entry in
 * `specs/future/mobile-app.md` § 12.
 *
 * Phone auth is *not* gone, and must not be deleted: a number is still what
 * missed-call forwarding is keyed on, what the discovery directory hashes, and
 * what ties a voicemail to a later reply. An AT-Proto-first account acquires one
 * afterwards, from Settings (`linkPhone` on AuthContext) — which is why the flow
 * below stays wired rather than being replaced outright.
 *
 * TODO: E.164 formatting/validation on the number field and a resend cooldown
 * (apps/web has both in `usePhoneOtpFlow`). The discovery-directory opt-in is a
 * SEPARATE consent surfaced at verification (spec § 7) — do not enrol silently.
 */
export default function Login() {
    const { startPhoneSignIn, confirmCode } = useAuth();
    const router = useRouter();
    // `placeholderTextColor` and ActivityIndicator's `color` take color strings,
    // not classNames — the two props on this screen that read the palette in JS.
    const colors = useThemeColors();

    const [handle, setHandle] = useState('');
    const [phone, setPhone] = useState('');
    const [code, setCode] = useState('');
    const [confirmation, setConfirmation] = useState<FirebaseAuthTypes.ConfirmationResult | null>(null);
    const [showPhone, setShowPhone] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    /**
     * Every sign-in path lands here. `router.replace` is explicit rather than
     * left to the auth listener: `index.tsx` is the gate that routes on auth
     * state, but it already redirected us here and unmounted, so the listener
     * firing does not bring it back.
     */
    function onSignedIn() {
        router.replace('/(tabs)/contacts');
    }

    async function run(action: () => Promise<void>) {
        setBusy(true);
        setError(null);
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

    const onSendCode = () =>
        run(async () => {
            setConfirmation(await startPhoneSignIn(phone.trim()));
        });

    const onConfirm = () =>
        run(async () => {
            if (!confirmation) return;
            await confirmCode(confirmation, code.trim());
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

            {error ? <Text className="text-sm text-destructive">{error}</Text> : null}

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
              * Phone OTP lives here for now rather than on the primary path. It
              * is still the mechanism behind Settings' link-phone flow; this is
              * only about which door the user comes through.
              */}
            {__DEV__ ? (
                <View className="mt-2 gap-3">
                    <Separator />

                    {DEV_LOGIN_CONFIGURED ? (
                        <>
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
                        </>
                    ) : null}

                    {!showPhone ? (
                        <Button
                            variant="outline"
                            onPress={() => setShowPhone(true)}
                            disabled={busy}
                            testID="show-phone-login-button"
                        >
                            Use a phone number instead
                        </Button>
                    ) : (
                        <View className="gap-3">
                            <Text className="text-sm text-muted-foreground">
                                {confirmation
                                    ? 'Enter the code we texted you'
                                    : 'Sign in with your phone number'}
                            </Text>

                            {!confirmation ? (
                                <TextInput
                                    className={inputClassName}
                                    value={phone}
                                    onChangeText={setPhone}
                                    placeholder="+1 555 000 1234"
                                    placeholderTextColor={colors.mutedForeground}
                                    keyboardType="phone-pad"
                                />
                            ) : (
                                <TextInput
                                    className={inputClassName}
                                    value={code}
                                    onChangeText={setCode}
                                    placeholder="123456"
                                    placeholderTextColor={colors.mutedForeground}
                                    keyboardType="number-pad"
                                />
                            )}

                            <Button
                                variant="outline"
                                onPress={confirmation ? onConfirm : onSendCode}
                                disabled={busy}
                                testID="phone-login-button"
                            >
                                {confirmation ? 'Verify' : 'Send code'}
                            </Button>
                        </View>
                    )}
                </View>
            ) : null}
        </View>
    );
}
