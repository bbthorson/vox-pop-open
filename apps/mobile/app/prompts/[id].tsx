import type { PromptShareTarget } from '@vox-pop/shared/types/prompt-share';
import { describePromptPerformance } from '@vox-pop/shared/types/prompt-performance';
import { formatRelative } from '@vox-pop/ui/lib/utils/format-relative';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { AudioPlayer } from '@/components/AudioPlayer';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { DashboardListRow } from '@/components/DashboardListRow';
import { PromptPerformance } from '@/components/PromptPerformance';
import { SharePromptSheet } from '@/components/SharePromptSheet';
import { ShareNeedsHandleNotice } from '@/components/ShareNeedsHandleNotice';
import { Skeleton } from '@/components/Skeleton';
import { StatusBadge } from '@/components/StatusBadge';
import { useInboxFeed } from '@/hooks/use-inbox';
import { useProfile } from '@/hooks/use-profile';
import { usePrompts, useSetPromptStatus } from '@/hooks/use-prompts';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { formatDuration } from '@/lib/format';
import { promptShareTarget } from '@/lib/prompt-share';
import { ScrollView, Text, View } from '@/tw';

/**
 * Prompt detail — **performance**: is this prompt getting interaction?
 *
 * The counterpart of apps/web's `PromptDetailPanel`, and deliberately the same
 * order: the prompt itself, then reach (views → reply rate), engagement,
 * sentiment, and the replies it drew. All of the numbers and sentences come
 * from `describePromptPerformance` in `@vox-pop/shared`, so the two dashboards
 * cannot disagree about what a figure means; this file only lays them out.
 *
 * The prompt is read from the list query rather than fetched on its own — that
 * list already carries the author-only analytics, and React Query's cache makes
 * a tap from the Prompts tab instant.
 */
export default function PromptDetailScreen() {
    const { id } = useLocalSearchParams<{ id: string }>();
    const router = useRouter();
    const colors = useThemeColors();

    const { data: prompts, isLoading } = usePrompts();
    const prompt = useMemo(() => prompts?.find((p) => p.id === id) ?? null, [prompts, id]);
    const setStatus = useSetPromptStatus();
    const { data: profile, isSuccess: profileLoaded } = useProfile();
    const [shareTarget, setShareTarget] = useState<PromptShareTarget | null>(null);

    // The prompt's replies, newest first — the same feed the inbox renders,
    // narrowed by prompt, so rows here and there are the same rows.
    const filters = useMemo(() => ({ view: 'live' as const, promptId: id ?? null }), [id]);
    const feed = useInboxFeed(filters);

    const headerOptions = {
        headerShown: true,
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.foreground,
    } as const;

    if (!prompt) {
        return (
            <View className="flex-1 bg-background">
                <Stack.Screen options={{ ...headerOptions, title: 'Prompt' }} />
                {isLoading ? (
                    <View className="gap-3 p-5">
                        <Skeleton className="h-6 w-2/3" />
                        <Skeleton className="h-20 w-full" />
                        <Skeleton className="h-20 w-full" />
                    </View>
                ) : (
                    <Text className="p-8 text-center text-muted-foreground">
                        This prompt isn&apos;t available. Go back and pull to refresh your prompts.
                    </Text>
                )}
            </View>
        );
    }

    const isArchived = prompt.status === 'archived';
    const performance = describePromptPerformance(prompt);
    const handle = profile?.handle ?? null;
    const target = handle ? promptShareTarget(prompt, handle) : null;
    // Not while the profile is still loading: no handle *yet* is not a problem.
    const needsHandle = profileLoaded && !handle;

    return (
        <View className="flex-1 bg-background">
            <Stack.Screen options={{ ...headerOptions, title: prompt.title }} />
            <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
                <View className="gap-6 px-5 py-5">
                    <View className="gap-2">
                        <View className="flex-row items-center gap-2">
                            <Text className="flex-shrink text-xl font-semibold text-foreground">
                                {prompt.title}
                            </Text>
                            {isArchived ? <StatusBadge status="archived" /> : null}
                        </View>
                        {prompt.audioUrl ? (
                            <AudioPlayer
                                url={prompt.audioUrl}
                                durationMs={prompt.durationMs}
                                testID="prompt-detail-audio"
                            />
                        ) : null}
                    </View>

                    <View className="flex-row gap-2">
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={target == null}
                            onPress={() => target && setShareTarget(target)}
                            testID="prompt-detail-share"
                        >
                            Share
                        </Button>
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={setStatus.isPending}
                            onPress={() =>
                                setStatus.mutate({
                                    promptId: prompt.id,
                                    status: isArchived ? 'live' : 'archived',
                                })
                            }
                            testID="prompt-detail-status"
                        >
                            {isArchived ? 'Restore' : 'Archive'}
                        </Button>
                    </View>

                    {needsHandle ? <ShareNeedsHandleNotice /> : null}

                    <PromptPerformance performance={performance} />

                    <View className="gap-2">
                        <Text className="text-sm font-semibold text-foreground">Replies</Text>
                        {feed.rows.length === 0 ? (
                            <Text className="text-sm text-muted-foreground">
                                {feed.isLoading
                                    ? 'Loading replies…'
                                    : 'No replies yet. Share the prompt link to start collecting them.'}
                            </Text>
                        ) : (
                            <View className="-mx-5">
                                {feed.rows.map((row) => {
                                    const label = row.caller_label || row.caller_uid || 'Unknown caller';
                                    const when = formatRelative(row.created_at);
                                    return (
                                        <DashboardListRow
                                            key={row.id}
                                            emphasis={row.is_unread ? 'unread' : 'default'}
                                            onSelect={() => router.push(`/replies/${row.id}`)}
                                            leftSlot={<Avatar name={label} size={40} />}
                                            title={label}
                                            metaLine={
                                                <Text
                                                    className="text-sm text-muted-foreground"
                                                    numberOfLines={2}
                                                >
                                                    {row.summary || row.transcript || 'Voicemail'}
                                                </Text>
                                            }
                                            rightSlot={
                                                <View className="items-end gap-1">
                                                    {when != null ? (
                                                        <Text className="text-xs text-muted-foreground">
                                                            {when}
                                                        </Text>
                                                    ) : null}
                                                    {row.duration_ms != null ? (
                                                        <Text className="text-xs text-muted-foreground">
                                                            {formatDuration(row.duration_ms)}
                                                        </Text>
                                                    ) : null}
                                                </View>
                                            }
                                            testID={`prompt-reply-${row.id}`}
                                        />
                                    );
                                })}
                            </View>
                        )}
                    </View>
                </View>
            </ScrollView>
            <SharePromptSheet target={shareTarget} onClose={() => setShareTarget(null)} />
        </View>
    );
}
