import type { LucideIcon } from 'lucide-react-native';
import React from 'react';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Text, View } from '@/tw';

/**
 * Shared chrome for the settings section screens — the **mobile** rendering of
 * the descriptors in `@vox-pop/shared/types/settings`.
 *
 * `apps/web` keeps the same set under
 * `components/features/user/settings/primitives.tsx`, with the same names and
 * parallel props so the two files read as mirrors. There is deliberately no
 * shared component layer: shadcn/DOM and NativeWind/RN have no honest common
 * denominator short of react-native-web, which is a much bigger bet than these
 * screens are worth. What IS shared is everything above the rendering — the
 * sections, the copy, the limits, the schema.
 *
 * `SettingsSectionShell` has no counterpart here: its job is a back link and a
 * page title, and on native the `Stack` header already provides both.
 */

export function HelpText({ children }: { children: React.ReactNode }) {
    return <Text className="mt-1 text-xs text-muted-foreground">{children}</Text>;
}

/** A titled block of related controls. */
export function SettingsGroup({
    title,
    description,
    children,
}: {
    title: string;
    description?: string;
    children: React.ReactNode;
}) {
    return (
        <View className="gap-4">
            <View>
                <Text className="text-sm font-semibold text-foreground">{title}</Text>
                {description ? (
                    <Text className="mt-0.5 text-xs text-muted-foreground">{description}</Text>
                ) : null}
            </View>
            <View className="gap-4 rounded-xl border border-border p-4">{children}</View>
        </View>
    );
}

/** Roadmap marker for a descriptor with `comingSoon: true`. */
export function ComingSoon() {
    return (
        <View className="rounded-full bg-muted px-2 py-0.5">
            <Text className="text-xs font-medium text-muted-foreground">Soon</Text>
        </View>
    );
}

/**
 * A labelled field: label, control, optional help, optional error.
 *
 * The label is presentational only — React Native has no `htmlFor`, so a field
 * also needs `accessibilityLabel` on its own `Input` to be named for TalkBack.
 * See the note on {@link Label}.
 */
export function Field({
    label,
    help,
    error,
    children,
}: {
    label: string;
    help?: React.ReactNode;
    error?: string;
    children: React.ReactNode;
}) {
    return (
        <View>
            <Text className="mb-1.5 text-xs font-medium text-muted-foreground">{label}</Text>
            {children}
            {help != null ? <HelpText>{help}</HelpText> : null}
            {error ? <Text className="mt-1 text-xs text-destructive">{error}</Text> : null}
        </View>
    );
}

/**
 * One line of a settings screen: icon, label, blurb, right-hand affordance.
 *
 * The same shape the hub rows use, so a roadmap entry and a live control read
 * as members of one list.
 */
export function SettingsRow({
    icon: Icon,
    label,
    blurb,
    right,
    muted = false,
}: {
    icon?: LucideIcon;
    label: string;
    blurb?: string;
    right?: React.ReactNode;
    /** Dim the row — used for unbuilt capabilities. */
    muted?: boolean;
}) {
    const colors = useThemeColors();

    return (
        <View className={cn('flex-row items-start justify-between gap-3', muted && 'opacity-60')}>
            <View className="min-w-0 flex-1 flex-row items-start gap-3">
                {/* lucide takes a colour string, not a className. */}
                {Icon ? <Icon color={colors.mutedForeground} size={20} /> : null}
                <View className="min-w-0 flex-1">
                    <Text className="text-sm font-medium text-foreground">{label}</Text>
                    {blurb ? <HelpText>{blurb}</HelpText> : null}
                </View>
            </View>
            {right}
        </View>
    );
}
