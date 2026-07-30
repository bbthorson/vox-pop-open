import type { FirebaseAuthTypes } from '@react-native-firebase/auth';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { useAuth } from '@/auth/AuthContext';
import { devLogin } from '@/auth/dev-login';
import { Button } from '@/components/Button';
import { Separator } from '@/components/Separator';
import { DEV_LOGIN_CONFIGURED } from '@/config/dev';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable, Text, TextInput, View } from '@/tw';

/**
 * Phone-verification screen (two-step SMS auth — spec § 3).
 *
 * Step 1: enter an E.164 number → `startPhoneSignIn` sends the SMS code.
 * Step 2: enter the 6-digit code → `confirmCode` completes sign-in; the auth
 * listener in AuthContext then flips `index.tsx` over to the tabs.
 *
 * TODO(phase-2): AT Protocol sign-in becomes the primary path here and phone
 * OTP moves behind a `__DEV__` disclosure (later: MFA). E.164
 * formatting/validation on the number field, resend cooldown, and the
 * discovery-directory opt-in toggle is a SEPARATE consent surfaced at
 * verification (spec § 7) — do not enrol silently here.
 */
export default function Login() {
    const { startPhoneSignIn, confirmCode } = useAuth();
    const router = useRouter();
    // `placeholderTextColor` and ActivityIndicator's `color` take color strings,
    // not classNames — the two props on this screen that read the palette in JS.
    const colors = useThemeColors();

    const [phone, setPhone] = useState('');
    const [code, setCode] = useState('');
    const [confirmation, setConfirmation] = useState<FirebaseAuthTypes.ConfirmationResult | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function onDevLogin() {
        setBusy(true);
        setError(null);
        try {
            await devLogin();
            // Navigate explicitly, exactly as onConfirm does. `index.tsx` is the
            // gate that routes on auth state, but it already redirected us here
            // and unmounted — the auth listener firing does not bring it back.
            router.replace('/(tabs)/contacts');
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Dev login failed');
        } finally {
            setBusy(false);
        }
    }

    async function onSendCode() {
        setBusy(true);
        setError(null);
        try {
            const result = await startPhoneSignIn(phone.trim());
            setConfirmation(result);
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not send code');
        } finally {
            setBusy(false);
        }
    }

    async function onConfirm() {
        if (!confirmation) return;
        setBusy(true);
        setError(null);
        try {
            await confirmCode(confirmation, code.trim());
            router.replace('/(tabs)/contacts');
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Invalid code');
        } finally {
            setBusy(false);
        }
    }

    const inputClassName =
        'rounded-xl border border-border p-4 text-lg text-foreground';

    return (
        <View className="flex-1 justify-center gap-4 bg-background p-6">
            <Text className="text-3xl font-bold text-foreground">Vox Pop</Text>
            <Text className="text-base text-muted-foreground">
                {confirmation ? 'Enter the code we texted you' : 'Sign in with your phone number'}
            </Text>

            {!confirmation ? (
                <TextInput
                    className={inputClassName}
                    value={phone}
                    onChangeText={setPhone}
                    placeholder="+1 555 000 1234"
                    placeholderTextColor={colors.mutedForeground}
                    keyboardType="phone-pad"
                    autoFocus
                />
            ) : (
                <TextInput
                    className={inputClassName}
                    value={code}
                    onChangeText={setCode}
                    placeholder="123456"
                    placeholderTextColor={colors.mutedForeground}
                    keyboardType="number-pad"
                    autoFocus
                />
            )}

            {error ? <Text className="text-sm text-destructive">{error}</Text> : null}

            <Pressable
                accessibilityRole="button"
                className="items-center rounded-xl bg-primary p-4 disabled:opacity-60"
                disabled={busy}
                onPress={confirmation ? onConfirm : onSendCode}
            >
                {busy ? (
                    <ActivityIndicator color={colors.primaryForeground} />
                ) : (
                    <Text className="text-lg font-semibold text-primary-foreground">
                        {confirmation ? 'Verify' : 'Send code'}
                    </Text>
                )}
            </Pressable>

            {/*
              * Dev-only shortcut. `__DEV__` is a Metro build-time constant, so
              * this whole branch — and the transitive `devLogin` import — is
              * eliminated from a production bundle. DEV_LOGIN_CONFIGURED then
              * hides it in dev builds that are pointed at a real backend rather
              * than `npm run dev:stack`, where the route 404s anyway.
              *
              * This exists so Phases 3–6 can be built and demoed against seeded
              * data before the Phase-2 AT-Proto flow lands. See
              * src/auth/dev-login.ts.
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
                        Signs in as the seeded dev user against the local emulator. Development
                        builds only.
                    </Text>
                </View>
            ) : null}
        </View>
    );
}
