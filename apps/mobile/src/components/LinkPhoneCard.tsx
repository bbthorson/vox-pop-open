import { Check, Phone } from 'lucide-react-native';
import { useState } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { Button } from '@/components/Button';
import { Input } from '@/components/Input';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Text, View } from '@/tw';

/**
 * Attach a phone number to the signed-in account.
 *
 * **Why this is not an optional nicety.** AT Protocol is the app's primary
 * sign-in, which means an account can exist with no phone number at all — and
 * a number is what missed-call forwarding is keyed on (spec § 2), what the
 * discovery directory hashes (§ 7), and what makes a voicemail and a later
 * on-domain reply resolve to one identity. Without this card an AT-Proto-first
 * user cannot set up the product's core feature.
 *
 * Two steps: send the code, then confirm it. Both go to the BFF's Twilio Verify
 * endpoints via `linkPhone`/`confirmLinkPhone` on AuthContext — `/auth/otp/link`
 * on the confirm step, never `/auth/otp/verify`, so the number joins the current
 * account instead of signing into a separate one. There is no phone *sign-in*
 * to confuse this with any more.
 *
 * TODO: E.164 formatting/validation and a resend cooldown, matching apps/web's
 * `usePhoneOtpFlow`. The discovery-directory opt-in is a SEPARATE consent
 * (spec § 7) and does not belong on this card — do not enrol silently.
 */
export function LinkPhoneCard() {
    const { user, linkPhone, confirmLinkPhone } = useAuth();
    const colors = useThemeColors();

    const [phone, setPhone] = useState('');
    const [code, setCode] = useState('');
    // The confirmation handle is the E.164 number itself (Twilio Verify keys
    // its check on it), so this doubles as "have we sent a code yet".
    const [confirmation, setConfirmation] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // `user.phoneNumber` is populated by the link as soon as it completes, so
    // the confirmed state needs no local flag.
    if (user?.phoneNumber) {
        return (
            <View className="flex-row items-center gap-3 rounded-xl border border-border p-4">
                <Check color={colors.foreground} size={20} />
                <View className="flex-1">
                    <Text className="text-base text-foreground">{user.phoneNumber}</Text>
                    <Text className="text-xs text-muted-foreground">
                        Calls to this number can reach you.
                    </Text>
                </View>
            </View>
        );
    }

    async function run(action: () => Promise<void>) {
        setBusy(true);
        setError(null);
        try {
            await action();
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not add that number');
        } finally {
            setBusy(false);
        }
    }

    const onSendCode = () =>
        run(async () => {
            setConfirmation(await linkPhone(phone.trim()));
        });

    const onConfirm = () =>
        run(async () => {
            if (!confirmation) return;
            await confirmLinkPhone(confirmation, code.trim());
            setCode('');
            setConfirmation(null);
        });

    return (
        <View className="gap-3 rounded-xl border border-border p-4">
            <View className="flex-row items-center gap-3">
                <Phone color={colors.foreground} size={20} />
                <Text className="flex-1 text-base font-semibold text-foreground">
                    Add your phone number
                </Text>
            </View>

            <Text className="text-xs text-muted-foreground">
                Needed before calls can be forwarded to you. We only use it to route calls and put
                names on your voicemails.
            </Text>

            {!confirmation ? (
                <Input
                    value={phone}
                    onChangeText={setPhone}
                    placeholder="+1 555 000 1234"
                    keyboardType="phone-pad"
                    textContentType="telephoneNumber"
                />
            ) : (
                <Input
                    value={code}
                    onChangeText={setCode}
                    placeholder="123456"
                    keyboardType="number-pad"
                    textContentType="oneTimeCode"
                    autoFocus
                />
            )}

            {error ? <Text className="text-sm text-destructive">{error}</Text> : null}

            <Button
                variant="outline"
                onPress={confirmation ? onConfirm : onSendCode}
                isLoading={busy}
                disabled={(confirmation ? code : phone).trim().length === 0}
                testID="link-phone-button"
            >
                {confirmation ? 'Verify' : 'Send code'}
            </Button>
        </View>
    );
}
