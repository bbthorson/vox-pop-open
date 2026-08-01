import { formatRelative } from '@vox-pop/ui/lib/utils/format-relative';
import { MessageSquareQuote } from 'lucide-react-native';
import { useCallback } from 'react';
import { FlatList, RefreshControl } from 'react-native';
import { AudioPlayer } from '@/components/AudioPlayer';
import { Button } from '@/components/Button';
import { DashboardListRow } from '@/components/DashboardListRow';
import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/Skeleton';
import { StatusBadge } from '@/components/StatusBadge';
import { useLivePrompt, useSetPromptStatus } from '@/hooks/use-prompts';
import { useThemeColors } from '@/hooks/use-theme-colors';
import type { PromptItem } from '@/services/prompt-wire';
import { Text, View } from '@/tw';

/**
 * Prompts tab — the question callers hear.
 *
 * The § 2 pipeline plays the owner's **live prompt** as the voicemail greeting,
 * so this screen leads with that one prompt rather than presenting a flat
 * inventory the way the web dashboard does. That is the Twitter-vs-TweetDeck
 * split in miniature: web manages a portfolio, mobile answers "what do callers
 * hear right now, and how many people replied?"
 *
 * Free tier is one live prompt at a time (spec § 12; `docs/feature-gates.md`).
 * Per house policy this ships UNGATED — the greeting card names the single live
 * prompt because that is the honest consumer framing, not because anything here
 * enforces a limit.
 */

/** The live prompt, given top billing with playback. */
function GreetingCard({ prompt }: { prompt: PromptItem }) {
    return (
        <View className="gap-4 border-b border-border bg-muted/40 p-6">
            <View className="gap-1">
                <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Callers currently hear
                </Text>
                <Text className="text-lg font-semibold text-foreground">{prompt.title}</Text>
            </View>

            {prompt.audioUrl ? (
                <AudioPlayer
                    url={prompt.audioUrl}
                    durationMs={prompt.durationMs}
                    testID="greeting-audio"
                />
            ) : (
                <Text className="text-sm text-muted-foreground">
                    This prompt has no audio yet, so callers hear the default greeting.
                </Text>
            )}

            <Text className="text-sm text-muted-foreground">
                {prompt.replyCount === 1 ? '1 reply' : `${prompt.replyCount} replies`}
                {prompt.lastReplyAt != null ? ` · last ${formatRelative(prompt.lastReplyAt)}` : ''}
            </Text>
        </View>
    );
}

/** No live prompt — callers are hearing the default greeting. */
function NoGreetingCard() {
    return (
        <View className="gap-2 border-b border-border bg-muted/40 p-6">
            <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Callers currently hear
            </Text>
            <Text className="text-base text-foreground">The default greeting</Text>
            <Text className="text-sm text-muted-foreground">
                Restore a prompt below to greet callers in your own voice.
            </Text>
        </View>
    );
}

function PromptsSkeleton() {
    return (
        <View className="gap-6 p-6">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-6 w-3/4" />
            <Skeleton className="h-14 w-full rounded-xl" />
            {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-12 w-full" />
            ))}
        </View>
    );
}

export default function PromptsScreen() {
    const colors = useThemeColors();
    const { items, live, isLoading, isFetching, isError, refetch } = useLivePrompt();
    const setStatus = useSetPromptStatus();

    const onRefresh = useCallback(() => {
        void refetch();
    }, [refetch]);

    const renderItem = useCallback(
        ({ item }: { item: PromptItem }) => {
            const isArchived = item.status === 'archived';
            return (
                <DashboardListRow
                    emphasis={isArchived ? 'subtle' : 'default'}
                    title={item.title}
                    titleBadges={<StatusBadge status={isArchived ? 'archived' : 'active'} />}
                    metaLine={
                        <Text className="text-sm text-muted-foreground">
                            {item.replyCount === 1 ? '1 reply' : `${item.replyCount} replies`}
                        </Text>
                    }
                    rightSlot={
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={setStatus.isPending}
                            onPress={() =>
                                setStatus.mutate({
                                    promptId: item.id,
                                    status: isArchived ? 'live' : 'archived',
                                })
                            }
                        >
                            {isArchived ? 'Restore' : 'Archive'}
                        </Button>
                    }
                    testID={`prompt-row-${item.id}`}
                />
            );
        },
        [setStatus],
    );

    if (isLoading && items.length === 0) {
        return (
            <View className="flex-1 bg-background">
                <PromptsSkeleton />
            </View>
        );
    }

    return (
        <View className="flex-1 bg-background">
            <FlatList
                data={items}
                keyExtractor={(p) => p.id}
                renderItem={renderItem}
                // The greeting card scrolls with the list rather than pinning —
                // it is context for the list, not a permanent header.
                ListHeaderComponent={
                    items.length > 0 ? (
                        live ? (
                            <GreetingCard prompt={live} />
                        ) : (
                            <NoGreetingCard />
                        )
                    ) : null
                }
                refreshControl={
                    <RefreshControl
                        refreshing={isFetching && items.length > 0}
                        onRefresh={onRefresh}
                        tintColor={colors.mutedForeground}
                    />
                }
                ListEmptyComponent={
                    <EmptyState
                        icon={MessageSquareQuote}
                        title={isError ? "Couldn't load your prompts" : 'No prompts yet'}
                        description={
                            isError
                                ? 'Check your connection and pull to refresh.'
                                : 'A prompt is the question callers hear when they reach your voicemail.'
                        }
                        action={isError ? { label: 'Try again', onPress: onRefresh } : undefined}
                    />
                }
            />
        </View>
    );
}
