import { ChevronRight, LogOut, PhoneForwarded, ShieldCheck, Voicemail } from 'lucide-react-native';
import { useAuth } from '@/auth/AuthContext';
import { LinkPhoneCard } from '@/components/LinkPhoneCard';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable, ScrollView, Text, View } from '@/tw';

/**
 * Settings tab — the control surface for the call-killer (spec § 10, Phase 1).
 *
 * `LinkPhoneCard` is the one *wired* thing here, and it sits above the rest on
 * purpose: with AT Protocol as the primary sign-in an account can have no phone
 * number, and every row below it is inert until one exists (§ 2, § 7).
 *
 * The rows themselves are Phase-1 build targets, stubbed now as navigation
 * landmarks (stub-UI-defer-wiring): each opens a screen wired against a shipped
 * backend.
 *   - Call forwarding → apps/telephony forwarding setup/verify (§ 2.1).
 *   - Screening allowlist → BFF /users/me/screening (§ 6).
 *   - Voicemail routing → BFF /users/me/voicemail default+extensions (§ 2.0);
 *     the extension menu is effectively paid-tier (free = one live prompt).
 */
export default function SettingsScreen() {
    const { signOut } = useAuth();
    // lucide takes a `color` string, so icons read the generated palette.
    const colors = useThemeColors();

    return (
        <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-6 p-4">
            <LinkPhoneCard />

            <View className="overflow-hidden rounded-xl border border-border">
                <SettingsRow
                    icon={<PhoneForwarded color={colors.foreground} size={20} />}
                    label="Call forwarding"
                    chevronColor={colors.mutedForeground}
                />
                <SettingsRow
                    icon={<ShieldCheck color={colors.foreground} size={20} />}
                    label="Screening allowlist"
                    chevronColor={colors.mutedForeground}
                />
                <SettingsRow
                    icon={<Voicemail color={colors.foreground} size={20} />}
                    label="Voicemail routing"
                    chevronColor={colors.mutedForeground}
                />
            </View>

            <Pressable
                accessibilityRole="button"
                className="flex-row items-center gap-2 p-4"
                onPress={() => void signOut()}
            >
                <LogOut color={colors.destructive} size={20} />
                <Text className="text-base font-semibold text-destructive">Sign out</Text>
            </Pressable>
        </ScrollView>
    );
}

function SettingsRow({
    icon,
    label,
    chevronColor,
}: {
    icon: React.ReactNode;
    label: string;
    chevronColor: string;
}) {
    return (
        // TODO(phase-6): onPress → router.push to the corresponding setup screen.
        <Pressable accessibilityRole="button" className="flex-row items-center gap-4 p-4">
            {icon}
            <Text className="flex-1 text-base text-foreground">{label}</Text>
            <ChevronRight color={chevronColor} size={20} />
        </Pressable>
    );
}
