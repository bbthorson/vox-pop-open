import { Frown, Meh, Smile } from 'lucide-react-native';
import type { PromptPerformance as PromptPerformanceModel } from '@vox-pop/shared/types/prompt-performance';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Stat } from '@/components/Stat';
import { Text, View } from '@/tw';

/**
 * Mobile's renderer for the shared prompt-performance view-model
 * (`describePromptPerformance`). It is the counterpart of the sections in
 * apps/web's `PromptDetailPanel`: every number and sentence arrives already
 * decided, so this file only lays it out.
 *
 * The reach numbers are advisory — the beacon feeding them is public.
 */

const SENTIMENT_BG = {
    positive: 'bg-success',
    neutral: 'bg-warning',
    negative: 'bg-destructive',
} as const;

// Shape as well as colour: success and destructive sit close in lightness in
// the light scheme, so the legend must not rely on hue alone. Mirrors
// apps/web's PromptDetailPanel.
const SENTIMENT_ICON = { positive: Smile, neutral: Meh, negative: Frown } as const;
const SENTIMENT_TONE = { positive: 'success', neutral: 'warning', negative: 'destructive' } as const;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <View className="gap-2">
            <Text className="text-sm font-semibold text-foreground">{title}</Text>
            {children}
        </View>
    );
}

export function PromptPerformance({ performance }: { performance: PromptPerformanceModel }) {
    const { reach, summary, sentiment } = performance;
    const colors = useThemeColors();

    return (
        <View className="gap-6" testID="prompt-performance">
            {/* Reach leads: it is the context the reply count is read in. */}
            <Section title="Reach">
                {reach.kind === 'untracked' ? (
                    <Text className="text-sm text-muted-foreground">{reach.message}</Text>
                ) : (
                    <>
                        <View className="flex-row gap-3">
                            {reach.stats.map((s) => (
                                <Stat key={s.label} label={s.label} value={s.value} />
                            ))}
                        </View>
                        {reach.note ? (
                            <Text className="text-sm text-muted-foreground">{reach.note}</Text>
                        ) : null}
                    </>
                )}
            </Section>

            <View className="flex-row gap-3">
                <Stat label="Replies" value={summary.replies} />
                <Stat
                    label="Avg engagement"
                    value={summary.avgEngagement}
                    hint={summary.avgEngagementHint}
                />
            </View>

            <Section title="Sentiment">
                {sentiment.kind === 'chart' ? (
                    <View className="gap-2">
                        <View
                            accessibilityRole="image"
                            accessibilityLabel={sentiment.ariaLabel}
                            className="h-3 w-full flex-row gap-0.5 overflow-hidden rounded-full bg-muted"
                        >
                            {sentiment.segments.map((seg) =>
                                seg.count > 0 ? (
                                    <View
                                        key={seg.key}
                                        className={SENTIMENT_BG[seg.key]}
                                        style={{ width: `${seg.percent}%` }}
                                    />
                                ) : null,
                            )}
                        </View>
                        <View className="flex-row gap-4">
                            {sentiment.segments.map((seg) => {
                                const Icon = SENTIMENT_ICON[seg.key];
                                return (
                                <View key={seg.key} className="flex-row items-center gap-1.5">
                                    <Icon size={14} color={colors[SENTIMENT_TONE[seg.key]]} />
                                    <Text className="text-xs text-muted-foreground">
                                        {seg.label} {seg.count}
                                    </Text>
                                </View>
                                );
                            })}
                        </View>
                    </View>
                ) : sentiment.kind === 'gated' ? (
                    // The gate lives at the enrichment; this only surfaces it.
                    <Text className="text-sm text-muted-foreground">
                        Sentiment scoring isn&apos;t included in your plan.
                    </Text>
                ) : (
                    <Text className="text-sm text-muted-foreground">{sentiment.message}</Text>
                )}
            </Section>
        </View>
    );
}
