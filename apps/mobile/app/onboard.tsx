import { useState } from 'react';
import {
    View,
    Text,
    StyleSheet,
    TextInput,
    TouchableOpacity,
    Alert,
    ActivityIndicator,
    KeyboardAvoidingView,
    Platform,
    ScrollView,
    Linking,
} from 'react-native';
import { useRouter } from 'expo-router';
import { Audio } from 'expo-av';
import * as Notifications from 'expo-notifications';
import { Mic, Bell, Radio, Palette, Users, Sparkles, Link2, ChevronLeft } from 'lucide-react-native';
import auth from '@react-native-firebase/auth';
import { apiClient } from '../src/lib/api-client';
import { useAuth } from '../src/context/AuthContext';
import { colors, radius, fonts, spacing } from '../src/theme';
import { APP_CONFIG } from '../src/config/app';

type Step = 'handle' | 'permissions' | 'profile' | 'intent';
const STEPS: Step[] = ['handle', 'permissions', 'profile', 'intent'];

const USAGE_OPTIONS = [
    { key: 'podcaster', label: 'Podcaster', icon: Radio },
    { key: 'content_creator', label: 'Content Creator', icon: Palette },
    { key: 'community_manager', label: 'Community Manager', icon: Users },
    { key: 'curious', label: 'Just Curious', icon: Sparkles },
];

const LINK_PHONE_URL = `${process.env.EXPO_PUBLIC_API_URL}/auth/link-phone`;

export default function OnboardingScreen() {
    const router = useRouter();
    const { completeOnboarding, signOut } = useAuth();
    const [currentStep, setCurrentStep] = useState(0);
    const [loading, setLoading] = useState(false);
    const [showLinkingFlow, setShowLinkingFlow] = useState(false);

    // Handle step
    const [handle, setHandle] = useState('');
    const [handleError, setHandleError] = useState('');

    // Permissions step
    const [micGranted, setMicGranted] = useState(false);
    const [notifGranted, setNotifGranted] = useState(false);

    // Profile step
    const [displayName, setDisplayName] = useState('');
    const [bio, setBio] = useState('');

    // Intent step
    const [usageIntent, setUsageIntent] = useState('');

    const step = STEPS[currentStep];
    const progress = ((currentStep + 1) / STEPS.length) * 100;

    const goBack = () => {
        if (showLinkingFlow) {
            setShowLinkingFlow(false);
            return;
        }
        if (currentStep > 0) setCurrentStep(currentStep - 1);
    };

    // --- Existing Account Linking ---
    const handleOpenLinkingPage = () => {
        Linking.openURL(LINK_PHONE_URL);
    };

    const handleLinkedSignOut = async () => {
        await signOut();
    };

    // --- Handle Step ---
    const handleClaimHandle = async () => {
        const cleaned = handle.toLowerCase().replace(/[^a-z0-9_]/g, '');
        if (cleaned.length < 3) {
            setHandleError('Handle must be at least 3 characters');
            return;
        }
        if (cleaned.length > 20) {
            setHandleError('Handle must be 20 characters or less');
            return;
        }

        setLoading(true);
        setHandleError('');
        try {
            await apiClient.post('/users/me/handle', { handle: cleaned });
            setCurrentStep(1); // → permissions
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : 'Failed to claim handle';
            if (message.includes('taken')) {
                setHandleError('This handle is already taken');
            } else {
                setHandleError(message);
            }
        } finally {
            setLoading(false);
        }
    };

    // --- Permissions Step ---
    const requestMicrophone = async () => {
        const { granted } = await Audio.requestPermissionsAsync();
        setMicGranted(granted);
        if (!granted) {
            Alert.alert('Microphone Required', 'Vox Pop needs microphone access to record audio. Please enable it in your device settings.');
        }
    };

    const requestNotifications = async () => {
        const { status } = await Notifications.requestPermissionsAsync();
        setNotifGranted(status === 'granted');
    };

    const handlePermissionsContinue = () => {
        if (!micGranted) {
            Alert.alert('Microphone Required', 'You need to grant microphone access to continue.');
            return;
        }
        setCurrentStep(2); // → profile
    };

    // --- Profile Step ---
    const handleProfileSave = async () => {
        if (!displayName.trim() || displayName.trim().length < 2) {
            Alert.alert('Name Required', 'Please enter a display name (at least 2 characters).');
            return;
        }

        setLoading(true);
        try {
            await apiClient.patch('/users/me', {
                displayName: displayName.trim(),
                bio: bio.trim() || undefined,
            });
            setCurrentStep(3); // → intent
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : 'Failed to save profile';
            Alert.alert('Error', message);
        } finally {
            setLoading(false);
        }
    };

    // --- Intent Step ---
    const handleIntentSave = async () => {
        if (!usageIntent) {
            Alert.alert('Selection Required', 'Please select how you plan to use Vox Pop.');
            return;
        }

        setLoading(true);
        try {
            await apiClient.patch('/users/me', { usageIntent });
            completeOnboarding();
            router.replace('/(tabs)/inbox');
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : 'Failed to save';
            Alert.alert('Error', message);
        } finally {
            setLoading(false);
        }
    };

    // --- Linking Flow (overlay) ---
    if (showLinkingFlow) {
        return (
            <KeyboardAvoidingView
                style={styles.container}
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            >
                <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
                    <TouchableOpacity onPress={goBack} style={styles.backButton}>
                        <ChevronLeft size={20} color={colors.primary} />
                        <Text style={styles.backText}>Back</Text>
                    </TouchableOpacity>

                    <View style={styles.stepContent}>
                        <View style={styles.iconCircleLarge}>
                            <Link2 size={32} color={colors.primary} />
                        </View>
                        <Text style={styles.stepTitle}>Link your phone</Text>
                        <Text style={styles.stepSubtitle}>
                            To connect your phone number to your existing account, you'll need to link it on the web.
                        </Text>

                        <View style={styles.linkingSteps}>
                            <Text style={styles.linkingStep}>1. Tap the button below to open the linking page</Text>
                            <Text style={styles.linkingStep}>2. Sign in with your email</Text>
                            <Text style={styles.linkingStep}>3. Verify your phone number</Text>
                            <Text style={styles.linkingStep}>4. Come back here and sign in again</Text>
                        </View>

                        <TouchableOpacity
                            style={styles.button}
                            onPress={handleOpenLinkingPage}
                        >
                            <Text style={styles.buttonText}>Open Linking Page</Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                            style={[styles.button, styles.secondaryButton]}
                            onPress={handleLinkedSignOut}
                        >
                            <Text style={styles.secondaryButtonText}>I've linked my phone — Sign in again</Text>
                        </TouchableOpacity>
                    </View>
                </ScrollView>
            </KeyboardAvoidingView>
        );
    }

    return (
        <KeyboardAvoidingView
            style={styles.container}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
            {/* Progress bar */}
            <View style={styles.progressContainer}>
                <View style={[styles.progressBar, { width: `${progress}%` }]} />
            </View>

            <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
                {/* Back button */}
                {currentStep > 0 && (
                    <TouchableOpacity onPress={goBack} style={styles.backButton}>
                        <ChevronLeft size={20} color={colors.primary} />
                        <Text style={styles.backText}>Back</Text>
                    </TouchableOpacity>
                )}

                {/* Step 1: Handle */}
                {step === 'handle' && (
                    <View style={styles.stepContent}>
                        <Text style={styles.stepTitle}>Claim your handle</Text>
                        <Text style={styles.stepSubtitle}>This is how people will find you on Vox Pop</Text>

                        <View style={styles.handlePreview}>
                            <Text style={styles.handlePreviewText}>
                                {APP_CONFIG.DOMAIN}/{handle.toLowerCase().replace(/[^a-z0-9_]/g, '') || '...'}
                            </Text>
                        </View>

                        <View style={styles.handleInputContainer}>
                            <Text style={styles.handlePrefix}>@</Text>
                            <TextInput
                                style={styles.handleInput}
                                placeholder="your_handle"
                                placeholderTextColor={colors.mutedForeground}
                                value={handle}
                                onChangeText={(text) => {
                                    setHandle(text.toLowerCase().replace(/[^a-z0-9_]/g, ''));
                                    setHandleError('');
                                }}
                                autoCapitalize="none"
                                autoCorrect={false}
                                maxLength={20}
                                autoFocus
                            />
                        </View>
                        {handleError ? <Text style={styles.errorText}>{handleError}</Text> : null}

                        <TouchableOpacity
                            style={[styles.button, loading && styles.buttonDisabled]}
                            onPress={handleClaimHandle}
                            disabled={loading}
                        >
                            {loading ? (
                                <ActivityIndicator color={colors.white} />
                            ) : (
                                <Text style={styles.buttonText}>Claim Handle</Text>
                            )}
                        </TouchableOpacity>

                        <TouchableOpacity
                            style={styles.existingAccountLink}
                            onPress={() => setShowLinkingFlow(true)}
                        >
                            <Text style={styles.existingAccountText}>
                                Already have an account? <Text style={styles.existingAccountAction}>Link your phone</Text>
                            </Text>
                        </TouchableOpacity>
                    </View>
                )}

                {/* Step 2: Permissions */}
                {step === 'permissions' && (
                    <View style={styles.stepContent}>
                        <Text style={styles.stepTitle}>App permissions</Text>
                        <Text style={styles.stepSubtitle}>Vox Pop needs access to record and notify you</Text>

                        <TouchableOpacity
                            style={[styles.permissionRow, micGranted && styles.permissionGranted]}
                            onPress={requestMicrophone}
                        >
                            <View style={styles.permissionLeft}>
                                <View style={[styles.permissionIcon, micGranted && styles.permissionIconGranted]}>
                                    <Mic size={20} color={micGranted ? colors.success : colors.primary} />
                                </View>
                                <View>
                                    <Text style={styles.permissionTitle}>Microphone</Text>
                                    <Text style={styles.permissionDesc}>Required to record audio</Text>
                                </View>
                            </View>
                            <Text style={[styles.permissionStatus, micGranted && styles.permissionStatusGranted]}>
                                {micGranted ? 'Granted' : 'Enable'}
                            </Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                            style={[styles.permissionRow, notifGranted && styles.permissionGranted]}
                            onPress={requestNotifications}
                        >
                            <View style={styles.permissionLeft}>
                                <View style={[styles.permissionIcon, notifGranted && styles.permissionIconGranted]}>
                                    <Bell size={20} color={notifGranted ? colors.success : colors.primary} />
                                </View>
                                <View>
                                    <Text style={styles.permissionTitle}>Notifications</Text>
                                    <Text style={styles.permissionDesc}>Get notified when you receive replies</Text>
                                </View>
                            </View>
                            <Text style={[styles.permissionStatus, notifGranted && styles.permissionStatusGranted]}>
                                {notifGranted ? 'Granted' : 'Enable'}
                            </Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                            style={[styles.button, !micGranted && styles.buttonDisabled]}
                            onPress={handlePermissionsContinue}
                        >
                            <Text style={styles.buttonText}>Continue</Text>
                        </TouchableOpacity>
                    </View>
                )}

                {/* Step 3: Profile */}
                {step === 'profile' && (
                    <View style={styles.stepContent}>
                        <Text style={styles.stepTitle}>Your profile</Text>
                        <Text style={styles.stepSubtitle}>Tell people a little about yourself</Text>

                        <Text style={styles.label}>Display Name</Text>
                        <TextInput
                            style={styles.input}
                            placeholder="Your name"
                            placeholderTextColor={colors.mutedForeground}
                            value={displayName}
                            onChangeText={setDisplayName}
                            maxLength={50}
                            autoFocus
                        />

                        <Text style={styles.label}>Bio (optional)</Text>
                        <TextInput
                            style={[styles.input, styles.bioInput]}
                            placeholder="What brings you to Vox Pop?"
                            placeholderTextColor={colors.mutedForeground}
                            value={bio}
                            onChangeText={setBio}
                            maxLength={160}
                            multiline
                            numberOfLines={3}
                        />
                        <Text style={styles.charCount}>{bio.length}/160</Text>

                        <TouchableOpacity
                            style={[styles.button, loading && styles.buttonDisabled]}
                            onPress={handleProfileSave}
                            disabled={loading}
                        >
                            {loading ? (
                                <ActivityIndicator color={colors.white} />
                            ) : (
                                <Text style={styles.buttonText}>Continue</Text>
                            )}
                        </TouchableOpacity>
                    </View>
                )}

                {/* Step 4: Usage Intent */}
                {step === 'intent' && (
                    <View style={styles.stepContent}>
                        <Text style={styles.stepTitle}>How will you use Vox Pop?</Text>
                        <Text style={styles.stepSubtitle}>Help us personalize your experience</Text>

                        <View style={styles.intentGrid}>
                            {USAGE_OPTIONS.map((option) => {
                                const Icon = option.icon;
                                const selected = usageIntent === option.key;
                                return (
                                    <TouchableOpacity
                                        key={option.key}
                                        style={[
                                            styles.intentOption,
                                            selected && styles.intentSelected,
                                        ]}
                                        onPress={() => setUsageIntent(option.key)}
                                    >
                                        <Icon
                                            size={24}
                                            color={selected ? colors.primary : colors.mutedForeground}
                                            style={{ marginBottom: 8 }}
                                        />
                                        <Text
                                            style={[
                                                styles.intentLabel,
                                                selected && styles.intentLabelSelected,
                                            ]}
                                        >
                                            {option.label}
                                        </Text>
                                    </TouchableOpacity>
                                );
                            })}
                        </View>

                        <TouchableOpacity
                            style={[styles.button, loading && styles.buttonDisabled]}
                            onPress={handleIntentSave}
                            disabled={loading}
                        >
                            {loading ? (
                                <ActivityIndicator color={colors.white} />
                            ) : (
                                <Text style={styles.buttonText}>Get Started</Text>
                            )}
                        </TouchableOpacity>
                    </View>
                )}
            </ScrollView>
        </KeyboardAvoidingView>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: colors.background,
    },
    progressContainer: {
        height: 4,
        backgroundColor: colors.border,
        marginTop: 50,
    },
    progressBar: {
        height: 4,
        backgroundColor: colors.primary,
    },
    scrollContent: {
        flexGrow: 1,
        padding: spacing.lg,
    },
    backButton: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: spacing.md,
        gap: 4,
    },
    backText: {
        color: colors.primary,
        fontSize: fonts.md,
    },
    stepContent: {
        flex: 1,
        justifyContent: 'center',
    },
    stepTitle: {
        fontSize: fonts['3xl'],
        fontWeight: 'bold',
        marginBottom: 8,
        color: colors.foreground,
    },
    stepSubtitle: {
        fontSize: fonts.md,
        color: colors.mutedForeground,
        marginBottom: 32,
    },
    // Handle step
    handlePreview: {
        backgroundColor: colors.secondary,
        padding: 12,
        borderRadius: radius.sm,
        marginBottom: spacing.md,
    },
    handlePreviewText: {
        fontSize: fonts.md,
        color: colors.foreground,
        fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    },
    handleInputContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius.md,
        marginBottom: 8,
        backgroundColor: colors.background,
    },
    handlePrefix: {
        fontSize: fonts.lg,
        color: colors.mutedForeground,
        paddingLeft: 16,
        fontWeight: '500',
    },
    handleInput: {
        flex: 1,
        height: 50,
        paddingHorizontal: 8,
        fontSize: fonts.md,
        color: colors.foreground,
    },
    input: {
        height: 50,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius.md,
        paddingHorizontal: 16,
        fontSize: fonts.md,
        marginBottom: 8,
        color: colors.foreground,
    },
    bioInput: {
        height: 80,
        textAlignVertical: 'top',
        paddingTop: 12,
    },
    label: {
        fontSize: fonts.sm,
        fontWeight: '600',
        color: colors.foreground,
        marginBottom: 6,
        marginTop: 8,
    },
    charCount: {
        fontSize: fonts.xs,
        color: colors.mutedForeground,
        textAlign: 'right',
        marginBottom: spacing.md,
    },
    errorText: {
        color: colors.destructive,
        fontSize: fonts.sm,
        marginBottom: 12,
    },
    button: {
        height: 50,
        backgroundColor: colors.primary,
        borderRadius: radius.md,
        justifyContent: 'center',
        alignItems: 'center',
        marginTop: spacing.md,
    },
    buttonDisabled: {
        opacity: 0.6,
    },
    buttonText: {
        color: colors.white,
        fontSize: fonts.lg,
        fontWeight: '600',
    },
    // Existing account link
    existingAccountLink: {
        marginTop: spacing.lg,
        alignItems: 'center',
    },
    existingAccountText: {
        fontSize: fonts.sm,
        color: colors.mutedForeground,
    },
    existingAccountAction: {
        color: colors.primary,
        fontWeight: '600',
    },
    // Permissions
    permissionRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: spacing.md,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius.md,
        marginBottom: 12,
    },
    permissionGranted: {
        borderColor: colors.success,
        backgroundColor: colors.successLight,
    },
    permissionLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        flex: 1,
    },
    permissionIcon: {
        width: 40,
        height: 40,
        borderRadius: 20,
        backgroundColor: colors.highlight,
        alignItems: 'center',
        justifyContent: 'center',
    },
    permissionIconGranted: {
        backgroundColor: colors.successLight,
    },
    permissionTitle: {
        fontSize: fonts.md,
        fontWeight: '600',
        color: colors.foreground,
    },
    permissionDesc: {
        fontSize: fonts.xs + 1,
        color: colors.mutedForeground,
        marginTop: 2,
    },
    permissionStatus: {
        fontSize: fonts.sm,
        fontWeight: '600',
        color: colors.primary,
    },
    permissionStatusGranted: {
        color: colors.success,
    },
    // Intent grid
    intentGrid: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 12,
    },
    intentOption: {
        width: '47%',
        padding: 20,
        borderWidth: 2,
        borderColor: colors.border,
        borderRadius: radius.md,
        alignItems: 'center',
    },
    intentSelected: {
        borderColor: colors.primary,
        backgroundColor: colors.highlight,
    },
    intentLabel: {
        fontSize: fonts.sm + 1,
        fontWeight: '500',
        color: colors.foreground,
        textAlign: 'center',
    },
    intentLabelSelected: {
        color: colors.primary,
    },
    // Linking flow
    iconCircleLarge: {
        width: 72,
        height: 72,
        borderRadius: 36,
        backgroundColor: colors.highlight,
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: spacing.lg,
    },
    linkingSteps: {
        backgroundColor: colors.secondary,
        borderRadius: radius.md,
        padding: spacing.md,
        marginBottom: spacing.lg,
    },
    linkingStep: {
        fontSize: fonts.sm + 1,
        color: colors.foreground,
        marginBottom: 8,
        lineHeight: 22,
    },
    secondaryButton: {
        backgroundColor: 'transparent',
        borderWidth: 1,
        borderColor: colors.primary,
        marginTop: 12,
    },
    secondaryButtonText: {
        color: colors.primary,
        fontSize: fonts.md,
        fontWeight: '600',
    },
});
