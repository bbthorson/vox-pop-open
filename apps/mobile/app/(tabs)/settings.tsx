import { ChevronRight, LogOut, PhoneForwarded, ShieldCheck, Voicemail } from 'lucide-react-native';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '@/auth/AuthContext';
import { colors, fonts, radius, spacing } from '@/theme';

/**
 * Settings tab — the control surface for the call-killer (spec § 10, Phase 1).
 *
 * These rows are the Phase-1 build targets, stubbed now as navigation landmarks
 * (stub-UI-defer-wiring): each opens a screen wired against a shipped backend.
 *   - Call forwarding → apps/telephony forwarding setup/verify (§ 2.1).
 *   - Screening allowlist → BFF /users/me/screening (§ 6).
 *   - Voicemail routing → BFF /users/me/voicemail default+extensions (§ 2.0);
 *     the extension menu is effectively paid-tier (free = one live prompt).
 */
export default function SettingsScreen() {
    const { user, signOut } = useAuth();

    return (
        <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
            <Text style={styles.account}>{user?.phoneNumber ?? 'Signed in'}</Text>

            <View style={styles.group}>
                <Row icon={<PhoneForwarded color={colors.foreground} size={20} />} label="Call forwarding" />
                <Row icon={<ShieldCheck color={colors.foreground} size={20} />} label="Screening allowlist" />
                <Row icon={<Voicemail color={colors.foreground} size={20} />} label="Voicemail routing" />
            </View>

            <Pressable style={styles.signOut} onPress={() => void signOut()}>
                <LogOut color={colors.destructive} size={20} />
                <Text style={styles.signOutText}>Sign out</Text>
            </Pressable>
        </ScrollView>
    );
}

function Row({ icon, label }: { icon: React.ReactNode; label: string }) {
    return (
        // TODO(phase-1): onPress → router.push to the corresponding setup screen.
        <Pressable style={styles.row}>
            {icon}
            <Text style={styles.rowLabel}>{label}</Text>
            <ChevronRight color={colors.mutedForeground} size={20} />
        </Pressable>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.background },
    content: { padding: spacing.md, gap: spacing.lg },
    account: { fontSize: fonts.md, color: colors.mutedForeground },
    group: {
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius.md,
        overflow: 'hidden',
    },
    row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md },
    rowLabel: { flex: 1, fontSize: fonts.md, color: colors.foreground },
    signOut: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md },
    signOutText: { fontSize: fonts.md, color: colors.destructive, fontWeight: '600' },
});
