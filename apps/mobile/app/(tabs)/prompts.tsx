import { formatRelative } from '@vox-pop/ui/lib/utils/format-relative';
import { useRouter } from 'expo-router';
import { AlertCircle, MessageSquareQuote, Mic } from 'lucide-react-native';
import { useCallback, useMemo } from 'react';
import { FlatList, RefreshControl } from 'react-native';
import { AudioPlayer } from '@/components/AudioPlayer';
import { Button } from '@/components/Button';
import { DashboardListRow } from '@/components/DashboardListRow';
import { EmptyState } from '@/components/EmptyState';
import { SheetPicker, type PickerOption } from '@/components/SheetPicker';
import { Skeleton } from '@/components/Skeleton';
import { StatusBadge } from '@/components/StatusBadge';
import { useSetDefaultVoicemailPrompt, useVoicemailRouting } from '@/hooks/use-call-routing';
import { usePrompts, useSetPromptStatus } from '@/hooks/use-prompts';
import { useThemeColors } from '@/hooks/use-theme-colors';
import type { PromptItem } from '@/services/prompt-wire';
import {
    FOLLOW_LATEST,
    promptIdFromPickerValue,
    resolveVoicemailTarget,
    voicemailPickerOptions,
    type VoicemailTarget,
} from '@/services/voicemail-wire';
import { Pressable, Text, View } from '@/tw';

/**
 * Prompts tab — the question callers hear.
 *
 * The § 2 pipeline plays the owner's **live prompt** as the voicemail greeting,
 * so this screen leads with that one prompt rather than presenting a flat
 * inventory the way the web dashboard does. That is the Twitter-vs-TweetDeck
 * split in miniature: web manages a portfolio, mobile answers "what do callers
 * hear right now, and how many people replied?"
 *
 * Nothing here is gated. A free-tier cap of one live prompt was planned and
 * never built, and as of 2026-08-09 is probably being replaced by a paid number
 * for voicemail (`docs/feature-gates.md`) — so this screen is written for an
 * account holding as many live prompts as it likes, which is why the greeting is
 * a pinned choice rather than a derived one.
 */

/**
 * The write can 403/404 on a prompt the viewer doesn't own and 400 on an id
 * naming a reply. None are reachable from a picker built off the viewer's own
 * list, so they surface as their message rather than as bespoke handling —
 * matching `/settings/calls`.
 */
function greetingErrorText(error: unknown): string {
    return error instanceof Error && error.message
        ? error.message
        : 'Could not change your greeting.';
}

/**
 * The greeting, and the control that changes it.
 *
 * This card used to *derive* the greeting from recency (`findLivePrompt`) and
 * offer no way to change it. That reads fine at one live prompt and badly at
 * several — the greeting silently follows whichever prompt was recorded last,
 * which is a surprise rather than a choice. So it now reports the greeting the
 * server would actually play and lets you pin one.
 *
 * `resolveVoicemailTarget` mirrors the BFF's own resolution — pinned
 * `defaultPromptId` first, newest live prompt as the fallback — so the prompt
 * named here is the prompt telephony plays. Same rule, same module, as the
 * picker at `/settings/calls`; this is the second surface, not a second
 * implementation.
 */
function GreetingCard({
    target,
    options,
    defaultPromptId,
    onChange,
    error,
}: {
    target: Extract<VoicemailTarget, { kind: 'pinned' | 'latest' | 'stale-pin' }>;
    options: PickerOption[];
    defaultPromptId: string | null;
    onChange: (value: string) => void;
    error?: string;
}) {
    const colors = useThemeColors();
    const prompt = target.prompt;
    // A pin that no longer resolves changed the caller experience under the
    // user, and nothing else on this screen would tell them.
    const isStale = target.kind === 'stale-pin';

    return (
        <View className="gap-4 border-b border-border bg-muted/40 p-6">
            <View className="gap-1">
                <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Callers currently hear
                </Text>
                <Text className="text-lg font-semibold text-foreground">{prompt.title}</Text>
                <Text className="text-xs text-muted-foreground">
                    {target.kind === 'pinned'
                        ? 'Pinned — callers keep hearing this even after you publish a newer prompt.'
                        : isStale
                          ? 'Your pinned prompt is gone, so callers get your most recent one.'
                          : 'Following your most recent prompt.'}
                </Text>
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

            <View className="flex-row items-center justify-between gap-3">
                <Text className="text-sm text-foreground">Greeting</Text>
                <SheetPicker
                    accessibilityLabel="Voicemail greeting prompt"
                    title="Greet callers with"
                    value={defaultPromptId ?? FOLLOW_LATEST}
                    options={options}
                    // No spinner: the sheet closes on select and the readout
                    // above re-renders from the cache the mutation seeds, which
                    // is the confirmation that matters.
                    onChange={onChange}
                    className="max-w-[60%]"
                    testID="greeting-picker"
                />
            </View>

            {error != null ? (
                <View className="flex-row items-center gap-2">
                    <AlertCircle color={colors.destructive} size={14} />
                    <Text className="flex-1 text-xs text-destructive" accessibilityRole="alert">
                        {error}
                    </Text>
                </View>
            ) : null}
        </View>
    );
}

/**
 * `kind: 'none'` — every prompt is archived, so there is nothing to greet with.
 *
 * No picker here: its only option would be the follow-latest default the
 * account is already on.
 */
function NoGreetingCard() {
    return (
        <View className="gap-2 border-b border-border bg-muted/40 p-6">
            <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Callers currently hear
            </Text>
            <Text className="text-base text-foreground">The default greeting</Text>
            <Text className="text-sm text-muted-foreground">
                Restore a prompt below, or record a new one, to greet callers in your own voice.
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

/**
 * The way in to recording. An extended FAB rather than a header button: it is
 * the primary action on this surface, and the header slot on every tab is
 * already the settings gear (see `(tabs)/_layout.tsx`).
 */
function NewPromptButton({ onPress }: { onPress: () => void }) {
    const colors = useThemeColors();
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel="Record a new prompt"
            onPress={onPress}
            testID="new-prompt-fab"
            className="absolute bottom-6 right-6 flex-row items-center gap-2 rounded-full bg-primary px-5 py-4 active:opacity-90"
        >
            <Mic color={colors.primaryForeground} size={20} />
            <Text className="text-sm font-semibold text-primary-foreground">New prompt</Text>
        </Pressable>
    );
}

export default function PromptsScreen() {
    const colors = useThemeColors();
    const router = useRouter();
    const { data, isLoading, isFetching, isError, refetch } = usePrompts();
    // Memoised because it is `FlatList`'s `data`: a fresh array identity every
    // render re-renders every row. `useLivePrompt` used to do this, but its
    // recency-derived `live` is exactly what this screen stopped using.
    const items = useMemo(() => data ?? [], [data]);
    const setStatus = useSetPromptStatus();
    // Shares a query key with `/settings/calls`, so React Query dedupes this to
    // one request rather than fetching the routing twice.
    const { data: routing } = useVoicemailRouting();
    const setDefault = useSetDefaultVoicemailPrompt();

    // A failed routing read is not an error state: it means "we can't confirm a
    // pin", and the newest-live fallback this then describes is what telephony
    // does anyway. Hence `routing` being optional rather than gated on.
    const target = resolveVoicemailTarget(routing, items);
    const defaultPromptId = routing?.defaultPromptId ?? null;
    const pickerOptions = voicemailPickerOptions(items, defaultPromptId);

    const onRefresh = useCallback(() => {
        void refetch();
    }, [refetch]);

    const openComposer = useCallback(() => {
        router.push('/prompts/new');
    }, [router]);

    const onGreetingChange = useCallback(
        (value: string) => setDefault.mutate(promptIdFromPickerValue(value)),
        [setDefault],
    );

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
                // Clears the floating button, so the last row is never stranded
                // underneath it.
                contentContainerStyle={{ paddingBottom: 96 }}
                // The greeting card scrolls with the list rather than pinning —
                // it is context for the list, not a permanent header.
                ListHeaderComponent={
                    items.length > 0 ? (
                        target.kind === 'none' ? (
                            <NoGreetingCard />
                        ) : (
                            <GreetingCard
                                target={target}
                                options={pickerOptions}
                                defaultPromptId={defaultPromptId}
                                onChange={onGreetingChange}
                                error={
                                    setDefault.isError
                                        ? greetingErrorText(setDefault.error)
                                        : undefined
                                }
                            />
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
                        action={
                            isError
                                ? { label: 'Try again', onPress: onRefresh }
                                : { label: 'Record your first prompt', onPress: openComposer }
                        }
                    />
                }
            />
            <NewPromptButton onPress={openComposer} />
        </View>
    );
}
