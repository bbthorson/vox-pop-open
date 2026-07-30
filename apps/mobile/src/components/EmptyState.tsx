import React from 'react';
import type { LucideIcon } from 'lucide-react-native';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Text, View } from '@/tw';
import { Button } from './Button';

export interface EmptyStateProps {
    icon?: LucideIcon;
    title: string;
    description: string;
    action?: {
        label: string;
        onPress: () => void;
    };
    className?: string;
    testID?: string;
}

/**
 * Port of `packages/ui/src/components/ui/EmptyState.tsx`.
 *
 * **The `illustration` prop is dropped.** Web's three illustrations live in
 * `Illustrations.tsx` as inline SVG markup, which the plan lists as skipped —
 * porting them means rewriting each to `react-native-svg`, and they are the
 * decorative half of a component whose job is the message. Callers pass a
 * lucide `icon` instead, which every empty state on web already supports.
 *
 * `role="status"` + `aria-live="polite"` becomes `accessibilityLiveRegion`, so
 * TalkBack still announces the state when a list empties out — worth keeping,
 * since "your search returned nothing" is otherwise a silent screen change.
 */
export function EmptyState({
    icon: Icon,
    title,
    description,
    action,
    className,
    testID,
}: EmptyStateProps) {
    const colors = useThemeColors();

    return (
        <View
            accessibilityLiveRegion="polite"
            testID={testID}
            className={cn('flex-1 items-center justify-center px-8 py-12', className)}
        >
            {Icon != null && (
                <View className="mb-4 h-20 w-20 items-center justify-center rounded-full bg-primary/10">
                    {/* lucide takes a colour string, not a class. Web's
                        `text-primary/60` has no direct equivalent, so the
                        opacity moves onto the icon's own prop. */}
                    <Icon size={40} color={colors.primary} opacity={0.6} />
                </View>
            )}
            <Text className="mb-2 text-lg font-semibold text-foreground">{title}</Text>
            <Text className="mb-4 max-w-sm text-center text-sm text-muted-foreground">
                {description}
            </Text>
            {action != null && (
                <Button variant="outline" size="sm" className="mt-2" onPress={action.onPress}>
                    {action.label}
                </Button>
            )}
        </View>
    );
}
