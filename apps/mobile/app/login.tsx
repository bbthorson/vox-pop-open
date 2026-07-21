import type { FirebaseAuthTypes } from '@react-native-firebase/auth';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useAuth } from '@/auth/AuthContext';
import { colors, fonts, radius, spacing } from '@/theme';

/**
 * Phone-verification screen (two-step SMS auth — spec § 3).
 *
 * Step 1: enter an E.164 number → `startPhoneSignIn` sends the SMS code.
 * Step 2: enter the 6-digit code → `confirmCode` completes sign-in; the auth
 * listener in AuthContext then flips `index.tsx` over to the tabs.
 *
 * TODO(phase-0): E.164 formatting/validation on the number field, resend cooldown,
 * and the discovery-directory opt-in toggle is a SEPARATE consent surfaced at
 * verification (spec § 7) — do not enrol silently here.
 */
export default function Login() {
    const { startPhoneSignIn, confirmCode } = useAuth();
    const router = useRouter();

    const [phone, setPhone] = useState('');
    const [code, setCode] = useState('');
    const [confirmation, setConfirmation] = useState<FirebaseAuthTypes.ConfirmationResult | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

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

    return (
        <View style={styles.screen}>
            <Text style={styles.title}>Vox Pop</Text>
            <Text style={styles.subtitle}>
                {confirmation ? 'Enter the code we texted you' : 'Sign in with your phone number'}
            </Text>

            {!confirmation ? (
                <TextInput
                    style={styles.input}
                    value={phone}
                    onChangeText={setPhone}
                    placeholder="+1 555 000 1234"
                    placeholderTextColor={colors.mutedForeground}
                    keyboardType="phone-pad"
                    autoFocus
                />
            ) : (
                <TextInput
                    style={styles.input}
                    value={code}
                    onChangeText={setCode}
                    placeholder="123456"
                    placeholderTextColor={colors.mutedForeground}
                    keyboardType="number-pad"
                    autoFocus
                />
            )}

            {error ? <Text style={styles.error}>{error}</Text> : null}

            <Pressable
                style={[styles.button, busy && styles.buttonDisabled]}
                disabled={busy}
                onPress={confirmation ? onConfirm : onSendCode}
            >
                {busy ? (
                    <ActivityIndicator color={colors.white} />
                ) : (
                    <Text style={styles.buttonText}>{confirmation ? 'Verify' : 'Send code'}</Text>
                )}
            </Pressable>
        </View>
    );
}

const styles = StyleSheet.create({
    screen: {
        flex: 1,
        backgroundColor: colors.background,
        padding: spacing.lg,
        justifyContent: 'center',
        gap: spacing.md,
    },
    title: { fontSize: fonts['4xl'], fontWeight: '700', color: colors.foreground },
    subtitle: { fontSize: fonts.md, color: colors.mutedForeground },
    input: {
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius.md,
        padding: spacing.md,
        fontSize: fonts.lg,
        color: colors.foreground,
    },
    error: { color: colors.destructive, fontSize: fonts.sm },
    button: {
        backgroundColor: colors.primary,
        borderRadius: radius.md,
        padding: spacing.md,
        alignItems: 'center',
    },
    buttonDisabled: { opacity: 0.6 },
    buttonText: { color: colors.white, fontSize: fonts.lg, fontWeight: '600' },
});
