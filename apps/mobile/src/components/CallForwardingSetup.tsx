import { useState, useCallback } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, TextInput, ActivityIndicator, Linking, Platform, Alert } from 'react-native';
import { Phone, CheckCircle, AlertCircle, PhoneForwarded, Trash2, ExternalLink, Copy } from 'lucide-react-native';
import * as Clipboard from 'expo-clipboard';
import { useCallForwarding } from '../hooks/useCallForwarding';
import { colors, radius, fonts, spacing } from '../theme';

type WizardStep = 'idle' | 'phone-input' | 'tier-select' | 'instructions' | 'verifying' | 'verified' | 'failed';

export default function CallForwardingSetup() {
    const {
        config, configLoading, isPolling,
        lookup, lookupData, lookupLoading,
        setup, setupLoading, instructions,
        remove, removeLoading,
        verify, verifyLoading,
    } = useCallForwarding();

    const [step, setStep] = useState<WizardStep>('idle');
    const [phone, setPhone] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [initialized, setInitialized] = useState(false);

    // Set initial step based on existing config (once loaded)
    if (!initialized && !configLoading) {
        setInitialized(true);
        if (config) {
            if (config.verificationStatus === 'verified' && config.enabled) setStep('verified');
            else if (config.verificationStatus === 'failed') setStep('failed');
            else if (config.verificationStatus === 'verifying') setStep('verifying');
            else setStep('instructions');
        }
    }

    // Watch polling for verification result
    if (isPolling && config?.verificationStatus === 'verified' && step === 'verifying') {
        setStep('verified');
    }
    if (isPolling && config?.verificationStatus === 'failed' && step === 'verifying') {
        setStep('failed');
        setError(config.failureReason || 'Verification failed');
    }

    const handleCheckPhone = useCallback(async () => {
        const digits = phone.replace(/\D/g, '');
        if (digits.length < 10) {
            setError('Please enter a valid phone number.');
            return;
        }
        setError(null);
        try {
            const e164 = digits.startsWith('1') ? `+${digits}` : `+1${digits}`;
            await lookup(e164);
            setStep('tier-select');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to check phone number');
        }
    }, [phone, lookup]);

    const handleSetup = useCallback(async (tier: 'free' | 'paid') => {
        const digits = phone.replace(/\D/g, '');
        const e164 = digits.startsWith('1') ? `+${digits}` : `+1${digits}`;
        setError(null);
        try {
            await setup({ phoneNumber: e164, tier });
            setStep('instructions');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to setup forwarding');
        }
    }, [phone, setup]);

    const handleVerify = useCallback(async () => {
        setError(null);
        try {
            await verify();
            setStep('verifying');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to start verification');
        }
    }, [verify]);

    const handleRemove = useCallback(async () => {
        Alert.alert('Remove Forwarding', 'This will remove your call forwarding setup.', [
            { text: 'Cancel', style: 'cancel' },
            {
                text: 'Remove', style: 'destructive', onPress: async () => {
                    try {
                        await remove();
                        setStep('idle');
                        setPhone('');
                        setError(null);
                    } catch (err) {
                        Alert.alert('Error', err instanceof Error ? err.message : 'Failed to remove');
                    }
                },
            },
        ]);
    }, [remove]);

    const dialCode = useCallback((code: string) => {
        Linking.openURL(`tel:${encodeURIComponent(code)}`);
    }, []);

    const copyText = useCallback(async (text: string) => {
        await Clipboard.setStringAsync(text);
        Alert.alert('Copied', 'Copied to clipboard.');
    }, []);

    if (configLoading) {
        return (
            <View style={s.row}>
                <ActivityIndicator size="small" color={colors.primary} />
                <Text style={s.hint}>Loading...</Text>
            </View>
        );
    }

    return (
        <View>
            {/* Header */}
            <View style={s.headerRow}>
                <PhoneForwarded size={18} color={colors.mutedForeground} />
                <View style={s.headerText}>
                    <Text style={s.label}>Call Forwarding</Text>
                    <Text style={s.hint}>Forward missed calls to your VoxPop inbox</Text>
                </View>
            </View>

            {error && (
                <View style={s.errorBox}>
                    <AlertCircle size={16} color={colors.destructive} />
                    <Text style={s.errorText}>{error}</Text>
                </View>
            )}

            {/* Idle */}
            {step === 'idle' && (
                <TouchableOpacity style={s.outlineButton} onPress={() => { setStep('phone-input'); setError(null); }}>
                    <Phone size={16} color={colors.primary} />
                    <Text style={s.outlineButtonText}>Set Up Call Forwarding</Text>
                </TouchableOpacity>
            )}

            {/* Phone Input */}
            {step === 'phone-input' && (
                <View style={s.section}>
                    <Text style={s.hint}>Enter the phone number you want to forward to VoxPop.</Text>
                    <View style={s.phoneRow}>
                        <View style={s.phonePrefix}>
                            <Text style={s.phonePrefixText}>+1</Text>
                        </View>
                        <TextInput
                            style={s.phoneInput}
                            placeholder="(555) 123-4567"
                            placeholderTextColor={colors.mutedForeground}
                            value={phone}
                            onChangeText={setPhone}
                            keyboardType="phone-pad"
                            maxLength={14}
                            autoFocus
                        />
                    </View>
                    <View style={s.buttonRow}>
                        <TouchableOpacity
                            style={[s.primaryButton, lookupLoading && s.buttonDisabled]}
                            onPress={handleCheckPhone}
                            disabled={lookupLoading}
                        >
                            {lookupLoading && <ActivityIndicator size="small" color={colors.white} />}
                            <Text style={s.primaryButtonText}>Check My Number</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={s.ghostButton} onPress={() => { setStep('idle'); setError(null); }}>
                            <Text style={s.ghostButtonText}>Cancel</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            )}

            {/* Tier Select */}
            {step === 'tier-select' && lookupData && (
                <View style={s.section}>
                    {lookupData.carrier && (
                        <Text style={s.carrierInfo}>
                            Carrier: <Text style={s.carrierName}>{lookupData.carrier}</Text>
                            {lookupData.lineType ? ` · ${lookupData.lineType}` : ''}
                        </Text>
                    )}

                    <TouchableOpacity
                        style={[s.tierCard, setupLoading && s.buttonDisabled]}
                        onPress={() => handleSetup('free')}
                        disabled={setupLoading}
                    >
                        <Text style={s.tierTitle}>Free</Text>
                        <Text style={s.tierDesc}>Shared number. Works with most US carriers. Requires verification.</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={[s.tierCard, setupLoading && s.buttonDisabled]}
                        onPress={() => handleSetup('paid')}
                        disabled={setupLoading}
                    >
                        <View style={s.tierTitleRow}>
                            <Text style={s.tierTitle}>Dedicated Number</Text>
                            <Text style={s.tierPrice}>~$1.15/mo</Text>
                        </View>
                        <Text style={s.tierDesc}>Your own VoxPop number. Most reliable. Works with all carriers.</Text>
                    </TouchableOpacity>

                    {setupLoading && (
                        <View style={s.row}>
                            <ActivityIndicator size="small" color={colors.primary} />
                            <Text style={s.hint}>Setting up...</Text>
                        </View>
                    )}

                    <TouchableOpacity style={s.ghostButton} onPress={() => setStep('phone-input')}>
                        <Text style={s.ghostButtonText}>Back</Text>
                    </TouchableOpacity>
                </View>
            )}

            {/* Instructions */}
            {step === 'instructions' && (instructions || config) && (
                <View style={s.section}>
                    <Text style={s.hint}>Follow these steps to forward your calls, then verify the setup.</Text>

                    {config?.voxpopNumber && (
                        <TouchableOpacity style={s.codeBox} onPress={() => copyText(config.voxpopNumber)}>
                            <Text style={s.codeText}>{config.voxpopNumber}</Text>
                            <Copy size={14} color={colors.mutedForeground} />
                        </TouchableOpacity>
                    )}

                    {(instructions?.steps || []).map((text, i) => {
                        // Check if step contains a dial code (e.g. "dial *72+1555...")
                        const dialMatch = text.match(/dial\s+(\S+)/i);
                        return (
                            <View key={i} style={s.instructionStep}>
                                <Text style={s.stepNumber}>{i + 1}.</Text>
                                <View style={s.stepContent}>
                                    <Text style={s.stepText}>{text}</Text>
                                    {dialMatch && (
                                        <TouchableOpacity
                                            style={s.dialButton}
                                            onPress={() => dialCode(dialMatch[1])}
                                        >
                                            <ExternalLink size={14} color={colors.primary} />
                                            <Text style={s.dialButtonText}>
                                                {Platform.OS === 'android' ? 'Tap to Dial' : 'Open Dialer'}
                                            </Text>
                                        </TouchableOpacity>
                                    )}
                                </View>
                            </View>
                        );
                    })}

                    <View style={s.buttonRow}>
                        <TouchableOpacity
                            style={[s.primaryButton, verifyLoading && s.buttonDisabled]}
                            onPress={handleVerify}
                            disabled={verifyLoading}
                        >
                            {verifyLoading && <ActivityIndicator size="small" color={colors.white} />}
                            <Text style={s.primaryButtonText}>Verify Now</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={s.ghostButton} onPress={handleRemove} disabled={removeLoading}>
                            <Text style={s.ghostButtonText}>Cancel Setup</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            )}

            {/* Verifying */}
            {step === 'verifying' && (
                <View style={s.statusBox}>
                    <ActivityIndicator size="small" color={colors.primary} />
                    <View style={{ flex: 1 }}>
                        <Text style={s.statusTitle}>Calling your phone...</Text>
                        <Text style={s.statusHint}>Let it ring and forward to VoxPop. This may take up to 30 seconds.</Text>
                    </View>
                </View>
            )}

            {/* Verified */}
            {step === 'verified' && config && (
                <View style={s.section}>
                    <View style={s.successBox}>
                        <CheckCircle size={18} color={colors.success} />
                        <View style={{ flex: 1 }}>
                            <Text style={s.successTitle}>Forwarding Active</Text>
                            <Text style={s.successHint}>
                                {config.phoneNumber} → {config.voxpopNumber}
                                {config.tier === 'paid' ? ' (dedicated)' : ''}
                            </Text>
                        </View>
                    </View>
                    <TouchableOpacity style={s.destructiveButton} onPress={handleRemove} disabled={removeLoading}>
                        <Trash2 size={14} color={colors.destructive} />
                        <Text style={s.destructiveButtonText}>Remove Forwarding</Text>
                    </TouchableOpacity>
                </View>
            )}

            {/* Failed */}
            {step === 'failed' && (
                <View style={s.section}>
                    <View style={s.errorStatusBox}>
                        <AlertCircle size={18} color={colors.destructive} />
                        <View style={{ flex: 1 }}>
                            <Text style={s.errorStatusTitle}>Verification Failed</Text>
                            <Text style={s.errorStatusHint}>
                                {config?.failureReason || error || 'Your carrier may not support the forwarding header needed for the free tier.'}
                            </Text>
                        </View>
                    </View>
                    <View style={s.buttonRow}>
                        <TouchableOpacity style={s.primaryButton} onPress={() => { setError(null); setStep('instructions'); }}>
                            <Text style={s.primaryButtonText}>Try Again</Text>
                        </TouchableOpacity>
                        {config?.tier === 'free' && (
                            <TouchableOpacity style={s.outlineButton} onPress={async () => {
                                await remove();
                                setStep('tier-select');
                            }}>
                                <Text style={s.outlineButtonText}>Upgrade</Text>
                            </TouchableOpacity>
                        )}
                        <TouchableOpacity style={s.ghostButton} onPress={handleRemove} disabled={removeLoading}>
                            <Text style={s.ghostButtonText}>Remove</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            )}
        </View>
    );
}

const s = StyleSheet.create({
    headerRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
        marginBottom: spacing.sm,
    },
    headerText: { flex: 1 },
    label: {
        fontSize: fonts.sm,
        fontWeight: '500',
        color: colors.foreground,
    },
    hint: {
        fontSize: fonts.xs,
        color: colors.mutedForeground,
        marginTop: 1,
        marginBottom: spacing.sm,
    },
    section: { gap: spacing.sm },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    buttonRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        marginTop: spacing.xs,
    },

    // Phone input
    phoneRow: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    phonePrefix: {
        paddingHorizontal: 12,
        paddingVertical: 10,
        backgroundColor: colors.background,
        borderWidth: 1,
        borderRightWidth: 0,
        borderColor: colors.border,
        borderTopLeftRadius: radius.sm,
        borderBottomLeftRadius: radius.sm,
    },
    phonePrefixText: {
        fontSize: fonts.sm,
        color: colors.mutedForeground,
    },
    phoneInput: {
        flex: 1,
        borderWidth: 1,
        borderColor: colors.border,
        borderTopRightRadius: radius.sm,
        borderBottomRightRadius: radius.sm,
        paddingHorizontal: 12,
        paddingVertical: 10,
        fontSize: fonts.sm,
        color: colors.foreground,
        backgroundColor: colors.background,
    },

    // Tier cards
    tierCard: {
        padding: spacing.md,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius.md,
        backgroundColor: colors.background,
    },
    tierTitleRow: {
        flexDirection: 'row',
        alignItems: 'baseline',
        gap: 6,
    },
    tierTitle: {
        fontSize: fonts.sm,
        fontWeight: '600',
        color: colors.foreground,
    },
    tierPrice: {
        fontSize: fonts.xs,
        color: colors.mutedForeground,
    },
    tierDesc: {
        fontSize: fonts.xs,
        color: colors.mutedForeground,
        marginTop: 4,
        lineHeight: 18,
    },

    // Carrier info
    carrierInfo: {
        fontSize: fonts.sm,
        color: colors.mutedForeground,
        marginBottom: spacing.xs,
    },
    carrierName: {
        fontWeight: '600',
        color: colors.foreground,
    },

    // Code box
    codeBox: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: spacing.sm,
        backgroundColor: colors.background,
        borderRadius: radius.sm,
        borderWidth: 1,
        borderColor: colors.border,
    },
    codeText: {
        fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
        fontSize: fonts.xs,
        color: colors.foreground,
    },

    // Instruction steps
    instructionStep: {
        flexDirection: 'row',
        gap: 8,
    },
    stepNumber: {
        fontSize: fonts.sm,
        color: colors.mutedForeground,
        width: 20,
    },
    stepContent: { flex: 1 },
    stepText: {
        fontSize: fonts.sm,
        color: colors.foreground,
        lineHeight: 20,
    },
    dialButton: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        marginTop: 6,
        paddingVertical: 6,
        paddingHorizontal: 12,
        backgroundColor: colors.highlight,
        borderRadius: radius.sm,
        alignSelf: 'flex-start',
    },
    dialButtonText: {
        fontSize: fonts.sm,
        fontWeight: '500',
        color: colors.primary,
    },

    // Status boxes
    statusBox: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        padding: spacing.md,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: colors.primaryLight,
        backgroundColor: colors.highlight,
    },
    statusTitle: {
        fontSize: fonts.sm,
        fontWeight: '600',
        color: colors.foreground,
    },
    statusHint: {
        fontSize: fonts.xs,
        color: colors.mutedForeground,
        marginTop: 2,
    },
    successBox: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        padding: spacing.md,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: colors.success,
        backgroundColor: colors.successLight,
    },
    successTitle: {
        fontSize: fonts.sm,
        fontWeight: '600',
        color: colors.success,
    },
    successHint: {
        fontSize: fonts.xs,
        color: colors.mutedForeground,
        marginTop: 2,
    },
    errorBox: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        padding: spacing.sm,
        borderRadius: radius.sm,
        backgroundColor: '#FEF2F2',
        marginBottom: spacing.sm,
    },
    errorText: {
        fontSize: fonts.xs,
        color: colors.destructive,
        flex: 1,
    },
    errorStatusBox: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 12,
        padding: spacing.md,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: colors.destructive,
        backgroundColor: '#FEF2F2',
    },
    errorStatusTitle: {
        fontSize: fonts.sm,
        fontWeight: '600',
        color: colors.destructive,
    },
    errorStatusHint: {
        fontSize: fonts.xs,
        color: colors.mutedForeground,
        marginTop: 2,
        lineHeight: 18,
    },

    // Buttons
    primaryButton: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        backgroundColor: colors.primary,
        paddingHorizontal: 16,
        paddingVertical: 10,
        borderRadius: radius.sm,
    },
    primaryButtonText: {
        fontSize: fonts.sm,
        fontWeight: '600',
        color: colors.white,
    },
    outlineButton: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        borderWidth: 1,
        borderColor: colors.border,
        paddingHorizontal: 16,
        paddingVertical: 10,
        borderRadius: radius.sm,
    },
    outlineButtonText: {
        fontSize: fonts.sm,
        fontWeight: '500',
        color: colors.primary,
    },
    ghostButton: {
        paddingHorizontal: 12,
        paddingVertical: 10,
    },
    ghostButtonText: {
        fontSize: fonts.sm,
        color: colors.mutedForeground,
    },
    destructiveButton: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        borderWidth: 1,
        borderColor: '#FECACA',
        paddingHorizontal: 16,
        paddingVertical: 10,
        borderRadius: radius.sm,
    },
    destructiveButtonText: {
        fontSize: fonts.sm,
        fontWeight: '500',
        color: colors.destructive,
    },
    buttonDisabled: {
        opacity: 0.6,
    },
});
