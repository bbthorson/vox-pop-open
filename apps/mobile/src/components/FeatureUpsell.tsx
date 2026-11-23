import { FEATURE_UPSELL_COPY } from '@vox-pop/shared/types/feature-upsell';
import type { FeatureId } from '@vox-pop/shared/types/features';
import { Lock } from 'lucide-react-native';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { cn } from '@/lib/cn';
import { Text, View } from '@/tw';

/**
 * The upsell a tier gate renders in place of the control it gates — the port
 * of apps/web's `FeatureUpsell`, reading the same `FEATURE_UPSELL_COPY`, so a
 * paid feature is pitched the same way on both.
 *
 * **No link to buy, on purpose.** Web's version links to the pricing page on
 * the marketing site. App Store and Play rules restrict steering people to an
 * outside purchase from inside the app, and there is no in-app purchase to
 * point at instead (no Stripe yet, `docs/feature-gates.md`). So this names the
 * plan and stops; revisit when billing exists.
 *
 * `card` replaces a whole feature; `inline` is a one-liner for a slot inside a
 * form, which is where the create-prompt screen puts it.
 */
export function FeatureUpsell({
    feature,
    variant = 'card',
    className,
    testID,
}: {
    feature: FeatureId;
    variant?: 'card' | 'inline';
    className?: string;
    testID?: string;
}) {
    const colors = useThemeColors();
    const copy = FEATURE_UPSELL_COPY[feature];

    if (variant === 'inline') {
        return (
            <View className={cn('flex-row items-center gap-1.5', className)} testID={testID}>
                {/* lucide takes a colour string, not a className. */}
                <Lock color={colors.mutedForeground} size={12} />
                <Text className="flex-1 text-xs text-muted-foreground">
                    {copy.title} is part of <Text className="font-medium text-foreground">Creator Pro</Text>{' '}
                    (coming soon).
                </Text>
            </View>
        );
    }

    return (
        <View
            className={cn('gap-2 rounded-xl border border-border bg-muted/40 p-4', className)}
            testID={testID}
        >
            <View className="flex-row items-center gap-1.5">
                <Lock color={colors.mutedForeground} size={12} />
                <Text className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    Creator Pro · Coming soon
                </Text>
            </View>
            <Text className="text-sm font-semibold text-foreground">{copy.title}</Text>
            <Text className="text-sm text-muted-foreground">{copy.body}</Text>
        </View>
    );
}
