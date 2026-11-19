import type { PromptShareTarget } from '@vox-pop/shared/types/prompt-share';
import { describePromptPerformance } from '@vox-pop/shared/types/prompt-performance';
import { formatRelative } from '@vox-pop/ui/lib/utils/format-relative';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator } from 'react-native';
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
import { usePrompts, useRequestCaptions, useSetPromptStatus } from '@/hooks/use-prompts';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { ApiError } from '@/lib/api-error';
import { formatDuration } from '@/lib/format';
import { promptShareTarget } from '@/lib/prompt-share';
import { captionsState, type PromptItem } from '@/services/prompt-wire';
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

                    <CaptionsSection prompt={prompt} />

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

/** Says why asking for captions failed, in a sentence a creator can act on. Web's wording. */
function captionRequestError(err: unknown): string {
    if (err instanceof ApiError && err.status === 429) return 'Too many tries. Wait a few minutes, then try again.';
    return "Couldn't ask for captions. Try again in a minute.";
}

/**
 * Captions — the transcript the public prompt page shows while the question
 * plays (`capture.prompt-captions`).
 *
 * New prompts get one automatically. Ones recorded before that started have
 * none until their author asks, which is what "Add captions" does
 * (`POST /prompts/{postId}/transcribe`, the same call apps/web makes from its
 * share video dialog). While it runs, `usePrompts` re-reads the list until the
 * status settles, so this section updates by itself.
 */
function CaptionsSection({ prompt }: { prompt: PromptItem }) {
    const colors = useThemeColors();
    const request = useRequestCaptions();
    const state = captionsState(prompt);

    if (state === 'none') return null;

    return (
        <View className="gap-2" testID="prompt-captions">
            <Text className="text-sm font-semibold text-foreground">Captions</Text>
            {state === 'ready' ? (
                <Text className="text-sm text-muted-foreground" testID="prompt-captions-ready">
                    On. Your prompt page shows the words as the question plays.
                </Text>
            ) : state === 'pending' ? (
                <View className="flex-row items-center gap-2" testID="prompt-captions-pending">
                    <ActivityIndicator size="small" color={colors.mutedForeground} />
                    <Text className="flex-1 text-sm text-muted-foreground">
                        Making captions from your recording. This usually takes under a minute.
                    </Text>
                </View>
            ) : (
                <>
                    <Text className="text-sm text-muted-foreground" testID="prompt-captions-missing">
                        {prompt.transcriptStatus === 'failed'
                            ? "This prompt's captions couldn't be made. You can try again."
                            : 'This prompt has no captions yet. Add them and your prompt page shows the words as the question plays.'}
                    </Text>
                    <View className="flex-row">
                        <Button
                            variant="outline"
                            size="sm"
                            isLoading={request.isPending}
                            disabled={request.isPending}
                            onPress={() => request.mutate(prompt.id)}
                            testID="prompt-captions-add"
                        >
                            Add captions
                        </Button>
                    </View>
                    {request.isError ? (
                        <Text accessibilityRole="alert" className="text-sm text-destructive">
                            {captionRequestError(request.error)}
                        </Text>
                    ) : null}
                </>
            )}
        </View>
    );
}
