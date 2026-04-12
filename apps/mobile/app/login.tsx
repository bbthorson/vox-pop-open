import { useState, useRef, useEffect } from 'react';
import {
    View,
    Text,
    StyleSheet,
    TextInput,
    Alert,
    ActivityIndicator,
    TouchableOpacity,
    KeyboardAvoidingView,
    Platform,
} from 'react-native';
import { ChevronLeft } from 'lucide-react-native';
import auth, { FirebaseAuthTypes } from '@react-native-firebase/auth';
import { colors, radius, fonts, spacing } from '../src/theme';

type Step = 'phone' | 'otp';

export default function LoginScreen() {
    const [step, setStep] = useState<Step>('phone');
    const [phone, setPhone] = useState('');
    const [otp, setOtp] = useState('');
    const [loading, setLoading] = useState(false);
    const [resendCountdown, setResendCountdown] = useState(0);
    const confirmationRef = useRef<FirebaseAuthTypes.ConfirmationResult | null>(null);
    const otpInputRef = useRef<TextInput>(null);

    const fullPhoneNumber = `+1${phone.replace(/\D/g, '')}`;

    // Resend countdown timer
    useEffect(() => {
        if (resendCountdown <= 0) return;
        const timer = setInterval(() => {
            setResendCountdown(prev => prev - 1);
        }, 1000);
        return () => clearInterval(timer);
    }, [resendCountdown]);

    const handleSendOtp = async () => {
        const digits = phone.replace(/\D/g, '');
        if (digits.length !== 10) {
            Alert.alert('Invalid Number', 'Please enter a 10-digit US phone number.');
            return;
        }

        setLoading(true);
        try {
            const confirmation = await auth().signInWithPhoneNumber(fullPhoneNumber);
            confirmationRef.current = confirmation;
            setStep('otp');
            setResendCountdown(30);
            setTimeout(() => otpInputRef.current?.focus(), 100);
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : 'Failed to send code';
            if (message.includes('too-many-requests')) {
                Alert.alert('Too Many Attempts', 'Please wait a few minutes before trying again.');
            } else {
                Alert.alert('Error', message);
            }
        } finally {
            setLoading(false);
        }
    };

    const handleResendOtp = async () => {
        if (resendCountdown > 0) return;
        setLoading(true);
        try {
            const confirmation = await auth().signInWithPhoneNumber(fullPhoneNumber);
            confirmationRef.current = confirmation;
            setResendCountdown(30);
            setOtp('');
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : 'Failed to resend code';
            if (message.includes('too-many-requests')) {
                Alert.alert('Too Many Attempts', 'Please wait a few minutes before trying again.');
            } else {
                Alert.alert('Error', message);
            }
        } finally {
            setLoading(false);
        }
    };

    const handleVerifyOtp = async () => {
        if (otp.length !== 6) {
            Alert.alert('Invalid Code', 'Please enter the 6-digit code from your SMS.');
            return;
        }

        if (!confirmationRef.current) {
            Alert.alert('Error', 'No verification in progress. Please request a new code.');
            setStep('phone');
            return;
        }

        setLoading(true);
        try {
            await confirmationRef.current.confirm(otp);
            // AuthContext will detect the sign-in and handle routing
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : 'Verification failed';
            if (message.includes('invalid-verification-code')) {
                Alert.alert('Wrong Code', 'The code you entered is incorrect. Please try again.');
                setOtp('');
            } else {
                Alert.alert('Error', message);
            }
        } finally {
            setLoading(false);
        }
    };

    const handleBack = () => {
        setOtp('');
        setStep('phone');
        setResendCountdown(0);
        confirmationRef.current = null;
    };

    return (
        <KeyboardAvoidingView
            style={styles.container}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
            <View style={styles.content}>
                <Text style={styles.title}>Vox Pop</Text>
                <Text style={styles.subtitle}>
                    {step === 'phone' ? 'Enter your phone number to get started' : 'Enter the code we sent you'}
                </Text>

                {step === 'phone' ? (
                    <>
                        <View style={styles.phoneRow}>
                            <View style={styles.countryCode}>
                                <Text style={styles.countryCodeText}>+1</Text>
                            </View>
                            <TextInput
                                style={[styles.input, styles.phoneInput]}
                                placeholder="(555) 123-4567"
                                placeholderTextColor={colors.mutedForeground}
                                value={phone}
                                onChangeText={setPhone}
                                keyboardType="phone-pad"
                                maxLength={14}
                                autoFocus
                                accessibilityLabel="Phone number"
                            />
                        </View>
                        <TouchableOpacity
                            style={[styles.button, loading && styles.buttonDisabled]}
                            onPress={handleSendOtp}
                            disabled={loading}
                            accessibilityRole="button"
                            accessibilityLabel="Send verification code"
                        >
                            {loading ? (
                                <ActivityIndicator color={colors.white} />
                            ) : (
                                <Text style={styles.buttonText}>Send Code</Text>
                            )}
                        </TouchableOpacity>
                    </>
                ) : (
                    <>
                        <Text style={styles.phoneSent}>Code sent to {fullPhoneNumber}</Text>
                        <TextInput
                            ref={otpInputRef}
                            style={styles.input}
                            placeholder="123456"
                            placeholderTextColor={colors.mutedForeground}
                            value={otp}
                            onChangeText={setOtp}
                            keyboardType="number-pad"
                            maxLength={6}
                            textContentType="oneTimeCode"
                            accessibilityLabel="Verification code"
                        />
                        <TouchableOpacity
                            style={[styles.button, loading && styles.buttonDisabled]}
                            onPress={handleVerifyOtp}
                            disabled={loading}
                            accessibilityRole="button"
                            accessibilityLabel="Verify code"
                        >
                            {loading ? (
                                <ActivityIndicator color={colors.white} />
                            ) : (
                                <Text style={styles.buttonText}>Verify</Text>
                            )}
                        </TouchableOpacity>

                        <View style={styles.otpActions}>
                            <TouchableOpacity onPress={handleBack} style={styles.linkButton}>
                                <ChevronLeft size={16} color={colors.primary} />
                                <Text style={styles.linkText}>Different number</Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                                onPress={handleResendOtp}
                                style={styles.linkButton}
                                disabled={resendCountdown > 0 || loading}
                            >
                                <Text style={[styles.linkText, resendCountdown > 0 && styles.linkTextDisabled]}>
                                    {resendCountdown > 0 ? `Resend in ${resendCountdown}s` : 'Resend code'}
                                </Text>
                            </TouchableOpacity>
                        </View>
                    </>
                )}
            </View>
        </KeyboardAvoidingView>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: colors.background,
    },
    content: {
        flex: 1,
        justifyContent: 'center',
        paddingHorizontal: spacing.lg,
    },
    title: {
        fontSize: fonts['4xl'],
        fontWeight: 'bold',
        textAlign: 'center',
        marginBottom: 8,
        color: colors.foreground,
    },
    subtitle: {
        fontSize: fonts.md,
        color: colors.mutedForeground,
        textAlign: 'center',
        marginBottom: 32,
    },
    phoneRow: {
        flexDirection: 'row',
        marginBottom: 16,
    },
    countryCode: {
        height: 50,
        paddingHorizontal: 16,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius.md,
        justifyContent: 'center',
        marginRight: 8,
        backgroundColor: colors.secondary,
    },
    countryCodeText: {
        fontSize: fonts.md,
        color: colors.foreground,
    },
    input: {
        height: 50,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius.md,
        paddingHorizontal: 16,
        fontSize: fonts.lg,
        marginBottom: 16,
        color: colors.foreground,
    },
    phoneInput: {
        flex: 1,
        marginBottom: 0,
    },
    phoneSent: {
        fontSize: fonts.sm,
        color: colors.mutedForeground,
        textAlign: 'center',
        marginBottom: 16,
    },
    button: {
        height: 50,
        backgroundColor: colors.primary,
        borderRadius: radius.md,
        justifyContent: 'center',
        alignItems: 'center',
    },
    buttonDisabled: {
        opacity: 0.6,
    },
    buttonText: {
        color: colors.white,
        fontSize: fonts.lg,
        fontWeight: '600',
    },
    otpActions: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        marginTop: spacing.md,
    },
    linkButton: {
        flexDirection: 'row',
        alignItems: 'center',
        padding: 4,
        gap: 4,
    },
    linkText: {
        color: colors.primary,
        fontSize: fonts.sm,
    },
    linkTextDisabled: {
        color: colors.mutedForeground,
    },
});
