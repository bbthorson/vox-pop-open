import { useEffect, useState, useRef, useCallback } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, TextInput, Alert, ActivityIndicator, Switch } from 'react-native';
import { User, Pencil, Check, X, ChevronDown, ChevronUp, LogOut, Phone, Bell, AlertCircle, CheckCircle, Trash2, Mail } from 'lucide-react-native';
import * as Notifications from 'expo-notifications';
import { useAuth } from '../src/context/AuthContext';
import { sanitizeHandle } from '../src/lib/format';
import { APP_CONFIG } from '../src/config/app';
import { userService } from '../src/services/users';
import { apiClient } from '../src/lib/api-client';
import { notificationService } from '../src/services/notifications';
import { colors, radius, fonts, spacing } from '../src/theme';
import CallForwardingSetup from '../src/components/CallForwardingSetup';

const HANDLE_CHECK_DEBOUNCE = 500;

interface Profile {
    handle?: string | null;
    displayName?: string | null;
    avatarUrl?: string | null;
    bio?: string | null;
    phoneNumber?: string | null;
    email?: string;
}

export default function SettingsScreen() {
    const { user, signOut } = useAuth();
    const [profile, setProfile] = useState<Profile | null>(null);
    const [loading, setLoading] = useState(true);
    const [showAdvanced, setShowAdvanced] = useState(false);

    // Inline editing state
    const [editingField, setEditingField] = useState<'displayName' | 'bio' | 'handle' | 'email' | null>(null);
    const [editValue, setEditValue] = useState('');
    const [saving, setSaving] = useState(false);

    // Handle availability check
    const [handleStatus, setHandleStatus] = useState<'idle' | 'checking' | 'available' | 'taken'>('idle');
    const handleCheckTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Notifications
    const [notificationsEnabled, setNotificationsEnabled] = useState(false);
    const [notificationsLoading, setNotificationsLoading] = useState(false);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            const data = await userService.getMyProfile();
            if (!cancelled) {
                setProfile(data);
                setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, []);

    // Check notification permission state on mount
    useEffect(() => {
        (async () => {
            const { status } = await Notifications.getPermissionsAsync();
            setNotificationsEnabled(status === 'granted');
        })();
    }, []);

    // Debounced handle availability check
    useEffect(() => {
        if (editingField !== 'handle') return;
        if (handleCheckTimer.current) clearTimeout(handleCheckTimer.current);

        const trimmed = editValue.trim().toLowerCase();
        if (!trimmed || trimmed.length < 3 || trimmed === profile?.handle) {
            setHandleStatus('idle');
            return;
        }

        setHandleStatus('checking');
        handleCheckTimer.current = setTimeout(async () => {
            try {
                const data = await apiClient.get<{ available: boolean }>(`/users/me/handle/available?candidate=${encodeURIComponent(trimmed)}`);
                setHandleStatus(data.available ? 'available' : 'taken');
            } catch {
                setHandleStatus('idle');
            }
        }, HANDLE_CHECK_DEBOUNCE);

        return () => {
            if (handleCheckTimer.current) clearTimeout(handleCheckTimer.current);
        };
    }, [editValue, editingField, profile?.handle]);

    const handleSignOut = () => {
        Alert.alert('Sign Out', 'Are you sure you want to sign out?', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Sign Out', style: 'destructive', onPress: signOut },
        ]);
    };

    const startEditing = (field: 'displayName' | 'bio' | 'handle' | 'email') => {
        let currentValue = '';
        if (field === 'displayName') currentValue = profile?.displayName || '';
        else if (field === 'bio') currentValue = profile?.bio || '';
        else if (field === 'handle') currentValue = profile?.handle || '';
        else if (field === 'email') currentValue = profile?.email || '';
        setEditValue(currentValue);
        setEditingField(field);
        setHandleStatus('idle');
    };

    const cancelEditing = () => {
        setEditingField(null);
        setEditValue('');
        setHandleStatus('idle');
    };

    const handleDeleteAccount = () => {
        Alert.alert(
            'Delete Account',
            'This will permanently delete your account and all your data. This cannot be undone.',
            [
                { text: 'Cancel', style: 'cancel' },
                {
                    text: 'Delete My Account',
                    style: 'destructive',
                    onPress: () => {
                        Alert.alert(
                            'Are you absolutely sure?',
                            'All your prompts, replies, and profile data will be permanently deleted.',
                            [
                                { text: 'Cancel', style: 'cancel' },
                                {
                                    text: 'Yes, Delete Everything',
                                    style: 'destructive',
                                    onPress: async () => {
                                        try {
                                            await apiClient.delete('/users/me');
                                            signOut();
                                        } catch {
                                            Alert.alert('Error', 'Failed to delete account. Please try again.');
                                        }
                                    },
                                },
                            ],
                        );
                    },
                },
            ],
        );
    };

    const saveField = async () => {
        if (!editingField) return;

        const trimmed = editValue.trim();
        if (editingField === 'displayName' && trimmed.length < 2) {
            Alert.alert('Invalid', 'Display name must be at least 2 characters.');
            return;
        }
        if (editingField === 'email' && trimmed && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
            Alert.alert('Invalid', 'Please enter a valid email address.');
            return;
        }
        if (editingField === 'handle') {
            const sanitized = sanitizeHandle(trimmed);
            if (sanitized.length < 3) {
                Alert.alert('Invalid', 'Handle must be at least 3 characters.');
                return;
            }
            if (handleStatus === 'taken') {
                Alert.alert('Unavailable', 'This handle is already taken.');
                return;
            }
        }

        setSaving(true);
        try {
            const payload = editingField === 'handle'
                ? { handle: sanitizeHandle(trimmed) }
                : { [editingField]: trimmed || undefined };
            await apiClient.patch('/users/me', payload);
            setProfile(prev => prev ? { ...prev, ...payload } : prev);
            setEditingField(null);
            setEditValue('');
            setHandleStatus('idle');
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : 'Failed to save';
            Alert.alert('Error', message);
        } finally {
            setSaving(false);
        }
    };

    const toggleNotifications = useCallback(async (value: boolean) => {
        setNotificationsLoading(true);
        try {
            if (value) {
                await notificationService.registerForPushNotifications();
                const { status } = await Notifications.getPermissionsAsync();
                setNotificationsEnabled(status === 'granted');
                if (status !== 'granted') {
                    Alert.alert(
                        'Notifications Disabled',
                        'Please enable notifications in your device settings.',
                    );
                }
            } else {
                await notificationService.unregisterPushNotifications();
                setNotificationsEnabled(false);
            }
        } catch {
            Alert.alert('Error', 'Failed to update notification settings.');
        } finally {
            setNotificationsLoading(false);
        }
    }, []);

    const handle = profile?.handle || user?.displayName || 'user';
    const phone = profile?.phoneNumber || user?.phoneNumber;
    const displayName = profile?.displayName || (user?.displayName ?? undefined);
    const bio = profile?.bio ?? undefined;
    const sipAddress = handle ? `${handle}@${APP_CONFIG.SIP_DOMAIN}` : null;
    const isHandleMissing = !profile?.handle;

    return (
        <ScrollView style={styles.container} contentContainerStyle={styles.content}>
            {loading ? (
                <View style={styles.loadingContainer}>
                    <ActivityIndicator size="large" color={colors.primary} />
                </View>
            ) : (
                <>
                    {/* Handle warning banner */}
                    {isHandleMissing && (
                        <View style={styles.warningBanner}>
                            <AlertCircle size={18} color={colors.accent} />
                            <View style={styles.warningTextContainer}>
                                <Text style={styles.warningTitle}>Set your handle</Text>
                                <Text style={styles.warningDescription}>
                                    Choose a unique handle to create your public profile.
                                </Text>
                            </View>
                        </View>
                    )}

                    {/* ============================================ */}
                    {/* PROFILE GROUP                                */}
                    {/* ============================================ */}
                    <SettingsGroup title="Profile" description="Your public identity on Vox Pop">
                        {/* Avatar + identity header */}
                        <View style={styles.identityRow}>
                            <View style={styles.avatarCircle}>
                                <User size={32} color={colors.mutedForeground} />
                            </View>
                            <View style={styles.identityInfo}>
                                <Text style={styles.identityName} numberOfLines={1}>
                                    {displayName || handle}
                                </Text>
                                <Text style={styles.identityHandle} numberOfLines={1}>
                                    {APP_CONFIG.DOMAIN}/@{handle}
                                </Text>
                                {phone && (
                                    <Text style={styles.identityPhone}>{phone}</Text>
                                )}
                            </View>
                        </View>

                        <View style={styles.separator} />

                        {/* Handle */}
                        {renderEditableRow('Handle', profile?.handle ?? undefined, 'handle', 'Choose a handle')}
                        {/* Name */}
                        {renderEditableRow('Name', displayName, 'displayName', 'Add your name')}
                        {/* Email */}
                        {renderEditableRow('Email', profile?.email, 'email', 'Add your email')}
                        {/* Bio */}
                        {renderEditableRow('Bio', bio, 'bio', 'Add a bio', true, true)}
                    </SettingsGroup>

                    {/* ============================================ */}
                    {/* COMMUNICATION GROUP                          */}
                    {/* ============================================ */}
                    <SettingsGroup title="Communication" description="Notifications and integrations">
                        {/* Push notifications toggle */}
                        <View style={styles.settingRow}>
                            <View style={styles.settingRowLeft}>
                                <Bell size={18} color={colors.mutedForeground} />
                                <View style={styles.settingRowText}>
                                    <Text style={styles.settingLabel}>Push Notifications</Text>
                                    <Text style={styles.settingHint}>Get notified about new replies</Text>
                                </View>
                            </View>
                            {notificationsLoading ? (
                                <ActivityIndicator size="small" color={colors.primary} />
                            ) : (
                                <Switch
                                    value={notificationsEnabled}
                                    onValueChange={toggleNotifications}
                                    trackColor={{ false: colors.border, true: colors.primary }}
                                    thumbColor={colors.white}
                                />
                            )}
                        </View>

                        <View style={styles.separator} />

                        {/* Call Forwarding */}
                        <CallForwardingSetup />

                        <View style={styles.separator} />

                        {/* Advanced — SIP */}
                        <TouchableOpacity
                            style={styles.advancedToggle}
                            onPress={() => setShowAdvanced(!showAdvanced)}
                            activeOpacity={0.7}
                        >
                            <Text style={styles.advancedToggleText}>Advanced</Text>
                            {showAdvanced
                                ? <ChevronUp size={16} color={colors.mutedForeground} />
                                : <ChevronDown size={16} color={colors.mutedForeground} />
                            }
                        </TouchableOpacity>

                        {showAdvanced && (
                            <View style={styles.advancedContent}>
                                <Text style={styles.advancedLabel}>SIP Address</Text>
                                <Text style={styles.advancedHint}>
                                    Use this in a VoIP softphone to receive calls to your Vox Pop inbox.
                                </Text>
                                <Text style={styles.advancedValue} selectable numberOfLines={1}>
                                    {sipAddress || '-'}
                                </Text>
                            </View>
                        )}
                    </SettingsGroup>

                    {/* ============================================ */}
                    {/* ACCOUNT GROUP                                */}
                    {/* ============================================ */}
                    <SettingsGroup title="Account">
                        <TouchableOpacity style={styles.signOutButton} onPress={handleSignOut} activeOpacity={0.7}>
                            <LogOut size={18} color={colors.destructive} />
                            <Text style={styles.signOutText}>Sign Out</Text>
                        </TouchableOpacity>
                        <View style={styles.separator} />
                        <TouchableOpacity style={styles.deleteAccountButton} onPress={handleDeleteAccount} activeOpacity={0.7}>
                            <Trash2 size={18} color={colors.destructive} />
                            <Text style={styles.deleteAccountText}>Delete Account</Text>
                        </TouchableOpacity>
                    </SettingsGroup>

                    <View style={{ height: spacing.xl }} />
                </>
            )}
        </ScrollView>
    );

    // =====================================================================
    // Inline editable row — shared for handle, displayName, bio
    // =====================================================================
    function renderEditableRow(
        label: string,
        value: string | undefined,
        field: 'displayName' | 'bio' | 'handle' | 'email',
        placeholder: string,
        isLast = false,
        multiline = false,
    ) {
        const isEditing = editingField === field;
        const isHandle = field === 'handle';

        return (
            <View style={[styles.row, isLast && styles.lastRow]} key={field}>
                <Text style={styles.label}>{label}</Text>
                {isEditing ? (
                    <View style={styles.editContainer}>
                        <View style={isHandle ? styles.handleInputRow : undefined}>
                            {isHandle && (
                                <Text style={styles.handlePrefix}>@</Text>
                            )}
                            <TextInput
                                style={[
                                    styles.editInput,
                                    multiline && styles.editInputMultiline,
                                    isHandle && styles.handleInput,
                                ]}
                                value={editValue}
                                onChangeText={(text) => {
                                    if (isHandle) {
                                        setEditValue(sanitizeHandle(text));
                                    } else {
                                        setEditValue(text);
                                    }
                                }}
                                placeholder={placeholder}
                                placeholderTextColor={colors.mutedForeground}
                                autoFocus
                                multiline={multiline}
                                maxLength={isHandle ? 30 : field === 'bio' ? 500 : 50}
                                autoCapitalize={isHandle ? 'none' : 'sentences'}
                                autoCorrect={!isHandle}
                            />
                            {/* Handle status indicator */}
                            {isHandle && handleStatus === 'checking' && (
                                <ActivityIndicator size="small" color={colors.mutedForeground} style={styles.handleStatusIcon} />
                            )}
                            {isHandle && handleStatus === 'available' && (
                                <CheckCircle size={16} color={colors.success} style={styles.handleStatusIcon} />
                            )}
                            {isHandle && handleStatus === 'taken' && (
                                <AlertCircle size={16} color={colors.destructive} style={styles.handleStatusIcon} />
                            )}
                        </View>
                        {isHandle && handleStatus === 'taken' && (
                            <Text style={styles.handleError}>This handle is already taken.</Text>
                        )}
                        {isHandle && handleStatus === 'available' && (
                            <Text style={styles.handleSuccess}>Handle is available!</Text>
                        )}
                        <View style={styles.editActions}>
                            <TouchableOpacity onPress={cancelEditing} style={styles.editActionBtn} disabled={saving}>
                                <X size={18} color={colors.mutedForeground} />
                            </TouchableOpacity>
                            <TouchableOpacity
                                onPress={saveField}
                                style={styles.editActionBtn}
                                disabled={saving || (isHandle && handleStatus === 'taken')}
                            >
                                {saving ? (
                                    <ActivityIndicator size="small" color={colors.primary} />
                                ) : (
                                    <Check size={18} color={isHandle && handleStatus === 'taken' ? colors.border : colors.primary} />
                                )}
                            </TouchableOpacity>
                        </View>
                    </View>
                ) : (
                    <TouchableOpacity style={styles.valueRow} onPress={() => startEditing(field)}>
                        <Text
                            style={[styles.value, !value && styles.valuePlaceholder]}
                            numberOfLines={multiline ? 4 : 1}
                        >
                            {isHandle && value ? `@${value}` : value || placeholder}
                        </Text>
                        <Pencil size={14} color={colors.mutedForeground} style={{ marginLeft: 6 }} />
                    </TouchableOpacity>
                )}
            </View>
        );
    }
}

// =============================================================================
// SettingsGroup — card wrapper matching web's grouped layout
// =============================================================================
function SettingsGroup({ title, description, children }: {
    title: string;
    description?: string;
    children: React.ReactNode;
}) {
    return (
        <View style={styles.groupContainer}>
            <View style={styles.groupHeader}>
                <Text style={styles.groupTitle}>{title}</Text>
                {description && <Text style={styles.groupDescription}>{description}</Text>}
            </View>
            <View style={styles.card}>
                {children}
            </View>
        </View>
    );
}

// =============================================================================
// Styles
// =============================================================================
const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: colors.background,
    },
    content: {
        padding: spacing.lg,
    },
    loadingContainer: {
        paddingVertical: 80,
        alignItems: 'center',
    },

    // Warning banner
    warningBanner: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
        padding: spacing.md,
        backgroundColor: '#FFF8F0',
        borderWidth: 1,
        borderColor: '#FFE0B2',
        borderRadius: radius.md,
        marginBottom: spacing.lg,
    },
    warningTextContainer: {
        flex: 1,
    },
    warningTitle: {
        fontSize: fonts.sm,
        fontWeight: '600',
        color: colors.accent,
        marginBottom: 2,
    },
    warningDescription: {
        fontSize: fonts.xs,
        color: colors.accent,
        lineHeight: 18,
    },

    // Settings group
    groupContainer: {
        marginBottom: spacing.lg,
    },
    groupHeader: {
        marginBottom: spacing.sm,
    },
    groupTitle: {
        fontSize: fonts.sm,
        fontWeight: '600',
        color: colors.foreground,
    },
    groupDescription: {
        fontSize: fonts.xs,
        color: colors.mutedForeground,
        marginTop: 2,
    },

    // Card
    card: {
        backgroundColor: colors.secondary,
        borderRadius: radius.md,
        padding: spacing.md,
    },

    // Identity header inside profile card
    identityRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
    },
    avatarCircle: {
        width: 56,
        height: 56,
        borderRadius: 28,
        backgroundColor: colors.background,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: 2,
        borderColor: colors.borderLight,
    },
    identityInfo: {
        flex: 1,
    },
    identityName: {
        fontSize: fonts.md,
        fontWeight: '600',
        color: colors.foreground,
    },
    identityHandle: {
        fontSize: fonts.xs,
        color: colors.mutedForeground,
        marginTop: 1,
    },
    identityPhone: {
        fontSize: fonts.xs,
        color: colors.mutedForeground,
        marginTop: 1,
    },

    separator: {
        height: StyleSheet.hairlineWidth,
        backgroundColor: colors.border,
        marginVertical: 12,
    },

    // Editable rows
    row: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        paddingVertical: 12,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: colors.border,
    },
    lastRow: {
        borderBottomWidth: 0,
    },
    label: {
        fontSize: fonts.sm,
        color: colors.mutedForeground,
        paddingTop: 2,
    },
    value: {
        fontSize: fonts.sm,
        fontWeight: '500',
        color: colors.foreground,
        maxWidth: '60%',
        textAlign: 'right',
    },
    valuePlaceholder: {
        color: colors.mutedForeground,
        fontStyle: 'italic',
        fontWeight: '400',
    },
    valueRow: {
        flexDirection: 'row',
        alignItems: 'center',
        maxWidth: '65%',
    },
    editContainer: {
        flex: 1,
        marginLeft: 12,
    },
    editInput: {
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius.sm,
        paddingHorizontal: 10,
        paddingVertical: 8,
        fontSize: fonts.sm,
        color: colors.foreground,
        backgroundColor: colors.background,
    },
    editInputMultiline: {
        height: 80,
        textAlignVertical: 'top',
    },
    editActions: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        gap: 8,
        marginTop: 6,
    },
    editActionBtn: {
        padding: 6,
    },

    // Handle-specific
    handleInputRow: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    handlePrefix: {
        fontSize: fonts.sm,
        color: colors.mutedForeground,
        paddingHorizontal: 8,
        paddingVertical: 8,
        backgroundColor: colors.background,
        borderWidth: 1,
        borderRightWidth: 0,
        borderColor: colors.border,
        borderTopLeftRadius: radius.sm,
        borderBottomLeftRadius: radius.sm,
    },
    handleInput: {
        flex: 1,
        borderTopLeftRadius: 0,
        borderBottomLeftRadius: 0,
    },
    handleStatusIcon: {
        position: 'absolute',
        right: 10,
        top: 10,
    },
    handleError: {
        fontSize: fonts.xs,
        color: colors.destructive,
        marginTop: 4,
    },
    handleSuccess: {
        fontSize: fonts.xs,
        color: colors.success,
        marginTop: 4,
    },

    // Communication settings
    settingRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    settingRowLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        flex: 1,
    },
    settingRowText: {
        flex: 1,
    },
    settingLabel: {
        fontSize: fonts.sm,
        fontWeight: '500',
        color: colors.foreground,
    },
    settingHint: {
        fontSize: fonts.xs,
        color: colors.mutedForeground,
        marginTop: 1,
    },

    // Advanced
    advancedToggle: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingVertical: 4,
    },
    advancedToggleText: {
        fontSize: fonts.sm,
        color: colors.mutedForeground,
    },
    advancedContent: {
        marginTop: 8,
    },
    advancedLabel: {
        fontSize: fonts.sm,
        fontWeight: '600',
        color: colors.foreground,
        marginBottom: 4,
    },
    advancedHint: {
        fontSize: fonts.xs,
        color: colors.mutedForeground,
        marginBottom: 8,
        lineHeight: 18,
    },
    advancedValue: {
        fontSize: fonts.xs,
        fontFamily: 'monospace',
        color: colors.foreground,
        backgroundColor: colors.background,
        padding: 8,
        borderRadius: radius.sm,
        borderWidth: 1,
        borderColor: colors.border,
        overflow: 'hidden',
    },

    // Sign out
    signOutButton: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingVertical: 14,
    },
    signOutText: {
        color: colors.destructive,
        fontSize: fonts.md,
        fontWeight: '500',
    },
    deleteAccountButton: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingVertical: 14,
    },
    deleteAccountText: {
        color: colors.destructive,
        fontSize: fonts.sm,
        fontWeight: '500',
    },
});
