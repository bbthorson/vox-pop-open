import type { PromptShareTarget } from '@vox-pop/shared/types/prompt-share';
import { formatRelative } from '@vox-pop/ui/lib/utils/format-relative';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AlertCircle, MessageSquareQuote, Mic, Share2 } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, RefreshControl } from 'react-native';
import { AudioPlayer } from '@/components/AudioPlayer';
import { DOT_COMPACT_SIZE } from '@/lib/dot-geometry';
import { Button } from '@/components/Button';
import { DashboardListRow } from '@/components/DashboardListRow';
import { EmptyState } from '@/components/EmptyState';
import { SharePromptSheet } from '@/components/SharePromptSheet';
import { ShareNeedsHandleNotice } from '@/components/ShareNeedsHandleNotice';
import { SheetPicker, type PickerOption } from '@/components/SheetPicker';
import { Skeleton } from '@/components/Skeleton';
import { StatusBadge } from '@/components/StatusBadge';
import { useSetDefaultVoicemailPrompt, useVoicemailRouting } from '@/hooks/use-call-routing';
import { useProfile } from '@/hooks/use-profile';
import { usePrompts, useSetPromptStatus } from '@/hooks/use-prompts';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { promptShareTarget } from '@/lib/prompt-share';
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
 * The share affordance, wherever a prompt is rendered.
 *
 * An icon button rather than a labelled one: it sits beside Archive on a row
 * that already spends most of its width on the title, and Share2 is the
 * platform's own glyph for this. The `accessibilityLabel` carries the name so
 * the control is not "button" to a screen reader.
 *
 * Renders nothing without a handle. A prompt's public URL is `/@handle/id`, so
 * an account that has not claimed one yet has no shareable link — and a button
 * that produces a 404 is worse than an absent one. That state is reachable:
 * `useProfile` returns null for "signed in, not onboarded".
 */
function ShareButton({
    target,
    onPress,
    testID,
}: {
    target: PromptShareTarget | null;
    onPress: (target: PromptShareTarget) => void;
    testID?: string;
}) {
    const colors = useThemeColors();
    if (target === null) return null;

    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Share ${target.title ?? 'prompt'}`}
            onPress={() => onPress(target)}
            testID={testID}
            className="rounded-full p-2 active:bg-accent/10"
        >
            <Share2 color={colors.mutedForeground} size={18} />
        </Pressable>
    );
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
    shareTarget,
    onShare,
}: {
    target: Extract<VoicemailTarget, { kind: 'pinned' | 'latest' | 'stale-pin' }>;
    options: PickerOption[];
    defaultPromptId: string | null;
    onChange: (value: string) => void;
    error?: string;
    /** The greeting prompt's share target, or null when there is no handle. */
    shareTarget: PromptShareTarget | null;
    onShare: (target: PromptShareTarget) => void;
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
                {/* Share sits with the greeting rather than only on the row
                    below: this is the prompt the creator is actively pointing
                    people at, so it is the one they reach for. Mirrors web's
                    detail-panel header action, which is the same moment. */}
                <View className="flex-row items-start justify-between gap-2">
                    <Text className="flex-1 text-lg font-semibold text-foreground">
                        {prompt.title}
                    </Text>
                    <ShareButton
                        target={shareTarget}
                        onPress={onShare}
                        testID="greeting-share"
                    />
                </View>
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
                    size={DOT_COMPACT_SIZE}
                    subject="greeting"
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
    // The share link is `/@handle/promptId` and every prompt here belongs to
    // the viewer, so one handle covers the whole screen. A null profile is
    // "signed in, not onboarded" — no handle claimed, nothing shareable yet.
    const { data: profile, isSuccess: profileLoaded } = useProfile();
    // Set by `/prompts/new` on a successful publish — see the effect below.
    const { share: shareParam } = useLocalSearchParams<{ share?: string }>();
    const viewerHandle = profile?.handle ?? null;
    // Only once the profile has actually loaded: while it is in flight there is
    // no handle *yet*, and flashing the notice would be a false alarm.
    const needsHandle = profileLoaded && !viewerHandle;
    const [shareTarget, setShareTarget] = useState<PromptShareTarget | null>(null);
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

    const toShareTarget = useCallback(
        (prompt: { id: string; title: string }): PromptShareTarget | null =>
            viewerHandle ? promptShareTarget(prompt, viewerHandle) : null,
        [viewerHandle],
    );

    /**
     * The post-publish hand-off: `/prompts/new` replaces to here with
     * `?share=<postId>` and this opens the sheet on that prompt.
     *
     * Waits for three things that do not arrive together — the refetched list
     * (so the prompt has a title), the profile (so there is a handle to build
     * the URL from), and the param — which is why this is an effect rather than
     * a render-time read. `consumedShareParam` makes it strictly one-shot: the
     * sheet must not reopen when the list refetches, and dismissing it must
     * stick even though the param is still on the route.
     */
    const consumedShareParam = useRef<string | null>(null);
    useEffect(() => {
        const requested = typeof shareParam === 'string' ? shareParam : null;
        if (!requested || consumedShareParam.current === requested) return;

        const prompt = items.find((p) => p.id === requested);
        if (!prompt) return;

        const target = toShareTarget(prompt);
        // No handle yet means no shareable link. Burn the param anyway: a
        // creator who onboards later should not be ambushed by a share sheet
        // for a prompt they published days ago.
        consumedShareParam.current = requested;
        if (target) setShareTarget(target);
    }, [shareParam, items, toShareTarget]);

    const renderItem = useCallback(
        ({ item }: { item: PromptItem }) => {
            const isArchived = item.status === 'archived';
            return (
                <DashboardListRow
                    emphasis={isArchived ? 'subtle' : 'default'}
                    onSelect={() => router.push(`/prompts/${item.id}`)}
                    title={item.title}
                    titleBadges={<StatusBadge status={isArchived ? 'archived' : 'active'} />}
                    metaLine={
                        <Text className="text-sm text-muted-foreground">
                            {item.replyCount === 1 ? '1 reply' : `${item.replyCount} replies`}
                        </Text>
                    }
                    rightSlot={
                        <View className="flex-row items-center gap-1">
                            {/* Share stays available on an archived prompt: the
                                public page is still served, and archiving is an
                                inbox-triage state rather than an unpublish. */}
                            <ShareButton
                                target={toShareTarget(item)}
                                onPress={setShareTarget}
                                testID={`prompt-share-${item.id}`}
                            />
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
                        </View>
                    }
                    testID={`prompt-row-${item.id}`}
                />
            );
        },
        [router, setStatus, toShareTarget],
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
                        <>
                            {needsHandle ? (
                                <View className="border-b border-border p-4">
                                    <ShareNeedsHandleNotice />
                                </View>
                            ) : null}
                            {target.kind === 'none' ? (
                                <NoGreetingCard />
                            ) : (
                                <GreetingCard
                                    target={target}
                                    options={pickerOptions}
                                    defaultPromptId={defaultPromptId}
                                    onChange={onGreetingChange}
                                    shareTarget={toShareTarget(target.prompt)}
                                    onShare={setShareTarget}
                                    error={
                                        setDefault.isError
                                            ? greetingErrorText(setDefault.error)
                                            : undefined
                                    }
                                />
                            )}
                        </>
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
            {/* One sheet for the whole screen, driven by which prompt opened
                it — the same arrangement `ReplyActionSheet` uses on the inbox,
                so a long list does not carry a modal per row. */}
            <SharePromptSheet target={shareTarget} onClose={() => setShareTarget(null)} />
        </View>
    );
}
