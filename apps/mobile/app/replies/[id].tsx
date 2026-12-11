import { RELATIONSHIPS_TAB_LABEL } from '@vox-pop/shared/types/people';
import { formatRelative } from '@vox-pop/ui/lib/utils/format-relative';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowDown, ArrowRight, ArrowUp, Download, MoreVertical } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioPlayer } from '@/components/AudioPlayer';
import { Badge } from '@/components/Badge';
import { Avatar } from '@/components/Avatar';
import { PushPrimer } from '@/components/PushPrimer';
import { ReplyActionSheet } from '@/components/ReplyActionSheet';
import { NotesField } from '@/components/NotesField';
import { Separator } from '@/components/Separator';
import {
    useAdjacentReplies,
    useMarkRead,
    useMarkUnread,
    useReply,
    useReplyAudioUrl,
    useReplyStatus,
    useSaveReplyNotes,
} from '@/hooks/use-inbox';
import { usePerson } from '@/hooks/use-people';
import { usePrompts } from '@/hooks/use-prompts';
import { useReplyDownload } from '@/hooks/use-reply-download';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { formatDuration } from '@/lib/format';
import type { InboxFilters } from '@/services/inbox-query';
import { Pressable, ScrollView, Text, View } from '@/tw';

/**
 * Voicemail detail — playback, AI scores, transcript, per-voicemail actions
 * (spec § 2).
 *
 * Reads from the `inbox_cache` the feed already populated rather than
 * re-fetching a single reply: the feed carries every field this screen renders,
 * so a network round-trip here would only add latency and a spinner to data
 * already in hand. Opening offline therefore works for anything ever listed —
 * and so does archiving, marking unread, or annotating it, since every mutation
 * writes the cache first.
 *
 * Opening a voicemail marks it read, mirroring the dashboard's behaviour on
 * selecting a reply.
 */
export default function ReplyDetail() {
    const { id } = useLocalSearchParams<{ id: string }>();
    const router = useRouter();
    const { data: reply } = useReply(id ?? '');
    const { data: resolvedAudioUrl } = useReplyAudioUrl(reply?.id ?? '', reply?.audio_url);
    const playbackAudioUrl = reply?.audio_url ?? resolvedAudioUrl ?? null;
    const markRead = useMarkRead();
    const markUnread = useMarkUnread();
    const replyStatus = useReplyStatus();
    const saveNotes = useSaveReplyNotes();
    const download = useReplyDownload();
    const colors = useThemeColors();
    const [isSheetOpen, setIsSheetOpen] = useState(false);
    /**
     * Raised the first time playback starts on this screen, which is what
     * unlocks the notifications soft-ask — see `PushPrimer` for why the ask is
     * anchored to listening rather than to launch or sign-in. One-way: the
     * dialog owns its own dismissal, and re-arming on every play would be a
     * second chance to interrupt the same session.
     */
    const [hasPlayed, setHasPlayed] = useState(false);
    const armPushPrimer = useCallback(() => setHasPlayed(true), []);

    /**
     * Which list the pager walks.
     *
     * Keyed off the open voicemail's own status rather than whatever the inbox
     * tab is filtered by: stepping off the end of the inbox into the archive
     * would be a silent change of context, and an archived voicemail's
     * neighbours are the other archived ones. `promptId: null` because the pager
     * spans prompts even when the list was narrowed to one — the neighbours a
     * reader means are the ones next to this voicemail in time.
     *
     * The view is `live` rather than `unread` for the same reason: reading a
     * voicemail removes it from `unread`, and a pager whose list shrinks under it
     * as you use it is worse than one that spans slightly more than the list you
     * came from.
     */
    const pagerFilters = useMemo<InboxFilters>(
        () => ({ view: reply?.status === 'archived' ? 'archived' : 'live', promptId: null }),
        [reply?.status],
    );
    const { prevId, nextId } = useAdjacentReplies(reply?.id ?? '', pagerFilters);

    /**
     * The prompt this voicemail answers, for the context line.
     *
     * Resolved from the prompts list rather than cached on the row: prompts have
     * no SQLite table (see `prompt-wire.ts` — deliberately, to avoid a second
     * reconciliation), and denormalizing the title onto every inbox row would
     * add one. Web resolves it the same way, from the prompt map its caller
     * already holds. The consequence is that the line is absent on a cold
     * offline open, which is why it renders conditionally rather than showing
     * "Untitled prompt" over a title we simply have not fetched.
     */
    const { data: prompts } = usePrompts();
    // The sender's row in the audience rollup, if they have one. Web links only
    // accounts it can resolve (by handle); here a link to a uid that is not in
    // the roster would open an empty person screen, so no row, no link.
    const { row: sender } = usePerson(reply?.caller_uid ?? undefined);
    const promptTitle = useMemo(
        () => prompts?.find((p) => p.id === reply?.prompt_id)?.title ?? null,
        [prompts, reply?.prompt_id],
    );

    /**
     * The root `Stack` sets `headerShown: false` and this route lives OUTSIDE
     * `(tabs)`, so without re-enabling the header here the screen renders with
     * no title and no back affordance — recoverable only via the Android
     * hardware back button. The tab layout can't cover this; it only styles its
     * own children. Colors come from the palette for the same reason they do
     * there: react-navigation takes color strings, not classNames.
     */
    const headerOptions = {
        headerShown: true,
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.foreground,
    } as const;

    /**
     * Voicemails the user has explicitly marked unread from this screen.
     *
     * Without this the undo lasts a single frame: marking unread flips
     * `is_unread` back to 1, which is a dependency of the mark-on-open effect
     * below, which immediately marks it read again. Web has the same trap and
     * the same fix (`markedRef` in `use-reply-read.ts`). Never cleared — the
     * voicemail is still open, so the automatic write must stay suppressed for
     * as long as this screen is looking at it.
     */
    const explicitlyUnread = useRef<Set<string>>(new Set());

    // Fire once per newly-opened unread voicemail. `markRead.mutate` is stable,
    // and the `is_unread` guard stops the post-republish re-render from
    // queueing a second call.
    useEffect(() => {
        if (reply?.is_unread && !explicitlyUnread.current.has(reply.id)) {
            markRead.mutate(reply.id);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [reply?.id, reply?.is_unread]);

    const handleMarkUnread = useCallback(
        (replyId: string) => {
            explicitlyUnread.current.add(replyId);
            markUnread.mutate(replyId);
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [markUnread.mutate],
    );

    // Bound to `reply.id`, not to `reply`: a new row object on every republish
    // would otherwise hand `NotesField` a fresh `onSave` mid-edit.
    const replyId = reply?.id;
    const handleSaveNotes = useCallback(
        async (notes: string) => {
            if (replyId == null) return;
            await saveNotes(replyId, notes);
        },
        [replyId, saveNotes],
    );

    /**
     * Step to the previous/next voicemail with `replace`, not `push`.
     *
     * Pushing would stack one route per voicemail walked past, so Back would
     * retrace them one at a time instead of returning to the inbox. Replace
     * keeps the pager a lateral move, which is what it looks like.
     */
    const goTo = useCallback(
        (replyId: string) => router.replace(`/replies/${replyId}`),
        [router],
    );

    if (!reply) {
        return (
            <View className="flex-1 bg-background">
                <Stack.Screen options={{ ...headerOptions, title: 'Voicemail' }} />
                <Text className="p-8 text-center text-muted-foreground">
                    This voicemail isn&apos;t available offline. Pull to refresh the inbox and try again.
                </Text>
            </View>
        );
    }

    const label = reply.caller_label || reply.caller_uid || 'Unknown caller';
    const when = formatRelative(reply.created_at);
    const isArchived = reply.status === 'archived';

    return (
        <View className="flex-1 bg-background">
            <Stack.Screen
                options={{
                    ...headerOptions,
                    title: label,
                    /* Web puts archive/restore in the detail header as bare icon
                       buttons. Here the same overflow trigger the list row uses
                       opens the same sheet, which also gives Mark unread a home
                       in detail — web's header has no room for a third icon. */
                    headerRight: () => (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Voicemail actions"
                            onPress={() => setIsSheetOpen(true)}
                            hitSlop={8}
                            className="rounded-full p-1.5 active:bg-accent/10"
                            testID="reply-detail-actions"
                        >
                            <MoreVertical size={20} color={colors.foreground} />
                        </Pressable>
                    ),
                }}
            />

            {/* Prompt context — the first thing on screen, because "which prompt
                is this answering?" is the question the detail view used to leave
                unanswered. Links to the prompt's performance screen, as web's
                panel links to its prompt pane. */}
            {promptTitle != null && reply.prompt_id ? (
                <Pressable
                    accessibilityRole="link"
                    accessibilityLabel={`Open prompt ${promptTitle}`}
                    onPress={() => router.push(`/prompts/${reply.prompt_id}`)}
                    className="border-b border-border/50 px-6 py-2 active:bg-accent/10"
                    testID="reply-detail-prompt-link"
                >
                    <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                        Reply to{' '}
                        <Text className="font-medium text-foreground underline">{promptTitle}</Text>
                    </Text>
                </Pressable>
            ) : null}

            {isArchived ? (
                <View className="flex-row items-center justify-between border-b border-border bg-muted/50 px-6 py-2">
                    <Text className="text-sm text-muted-foreground">This voicemail is archived</Text>
                    <Pressable
                        accessibilityRole="button"
                        onPress={() => replyStatus.mutate({ replyId: reply.id, status: 'live' })}
                    >
                        <Text className="text-sm font-medium text-primary">Restore</Text>
                    </Pressable>
                </View>
            ) : null}

            <ScrollView className="flex-1" contentContainerClassName="gap-6 p-6">
                <View className="items-center gap-3">
                    <Avatar name={label} size={72} />
                    <View className="items-center gap-1">
                        <Text className="text-xl font-semibold text-foreground">{label}</Text>
                        {when != null ? (
                            <Text className="text-sm text-muted-foreground">{when}</Text>
                        ) : null}
                    </View>
                    {sender ? (
                        <Pressable
                            accessibilityRole="link"
                            onPress={() => router.push(`/people/${reply.caller_uid}`)}
                            className="flex-row items-center gap-1 py-1"
                            testID="reply-detail-sender-link"
                        >
                            <Text className="text-sm text-primary">View in {RELATIONSHIPS_TAB_LABEL}</Text>
                            <ArrowRight size={14} color={colors.primary} />
                        </Pressable>
                    ) : null}
                </View>

                {playbackAudioUrl ? (
                    <View className="gap-3">
                        <AudioPlayer
                            url={playbackAudioUrl}
                            durationMs={reply.duration_ms}
                            onPlay={armPushPrimer}
                            testID="reply-audio"
                        />
                        {/* Duration · Download, matching the web panel's line
                            under the player. */}
                        <View className="items-center gap-1">
                            <View className="flex-row items-center gap-3">
                                {reply.duration_ms != null ? (
                                    <>
                                        <Text className="text-xs text-muted-foreground">
                                            {formatDuration(reply.duration_ms)}
                                        </Text>
                                        {/* Decorative separator — hidden from
                                            TalkBack, which would otherwise
                                            read it as "dot". */}
                                        <Text
                                            importantForAccessibility="no"
                                            className="text-xs text-muted-foreground"
                                        >
                                            ·
                                        </Text>
                                    </>
                                ) : null}
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel="Download this voicemail"
                                    accessibilityState={{ disabled: download.isPreparing }}
                                    disabled={download.isPreparing}
                                    onPress={() => void download.start(reply.id)}
                                    hitSlop={8}
                                    className="flex-row items-center gap-1.5"
                                    testID="reply-download"
                                >
                                    <Download size={14} color={colors.mutedForeground} />
                                    <Text className="text-xs text-muted-foreground">
                                        {/* The first download of a recording
                                            transcodes, so this is a real wait,
                                            not a flicker. */}
                                        {download.isPreparing ? 'Preparing…' : 'Download'}
                                    </Text>
                                </Pressable>
                            </View>
                            {download.error != null ? (
                                <Text
                                    accessibilityLiveRegion="polite"
                                    className="text-xs text-destructive"
                                >
                                    {download.error}
                                </Text>
                            ) : null}
                        </View>
                    </View>
                ) : (
                    // Enrichment can complete before the audio embed is hydrated, so
                    // this is a real intermediate state, not just an error case.
                    <Text className="text-center text-sm text-muted-foreground">
                        No audio attached to this message.
                    </Text>
                )}

                {/* AI scores — web's `ReplyDetailPanel` Insights section, same
                    labels. `engagement_score` is compared against null, not
                    tested for truthiness, for the reason web gives (July audit
                    R14): a falsy score must not hide the chip or the section.
                    The two strings keep truthiness, so an empty one renders no
                    blank pill. */}
                {reply.sentiment || reply.energy_level || reply.engagement_score != null ? (
                    <>
                        <Separator />
                        <View className="gap-2" testID="reply-insights">
                            <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                Insights
                            </Text>
                            <View className="flex-row flex-wrap gap-2">
                                {reply.sentiment ? (
                                    <Badge variant="secondary">{reply.sentiment}</Badge>
                                ) : null}
                                {reply.energy_level ? (
                                    <Badge variant="secondary">{`${reply.energy_level} Energy`}</Badge>
                                ) : null}
                                {reply.engagement_score != null ? (
                                    <Badge variant="secondary">{`Engagement: ${reply.engagement_score}/10`}</Badge>
                                ) : null}
                            </View>
                        </View>
                    </>
                ) : null}

                {reply.summary ? (
                    <>
                        <Separator />
                        <View className="gap-2">
                            <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                Summary
                            </Text>
                            <Text className="text-base leading-6 text-foreground">{reply.summary}</Text>
                        </View>
                    </>
                ) : null}

                {reply.transcript ? (
                    <>
                        <Separator />
                        <View className="gap-2">
                            <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                Transcript
                            </Text>
                            <Text className="text-base leading-6 text-foreground">{reply.transcript}</Text>
                        </View>
                    </>
                ) : null}

                {!reply.summary && !reply.transcript ? (
                    <Text className="text-center text-sm text-muted-foreground">
                        Transcription is still processing.
                    </Text>
                ) : null}

                <Separator />
                <View className="gap-2">
                    <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Notes
                    </Text>
                    {/* `key` remounts the field when the pager moves to another
                        voicemail, which is what triggers its unmount flush —
                        without it, `replace()` would reuse the instance and an
                        edit inside the debounce window would be lost. */}
                    <NotesField
                        key={reply.id}
                        initialValue={reply.notes ?? ''}
                        onSave={handleSaveNotes}
                        placeholder="Add private notes about this voicemail…"
                        testID="reply-notes"
                    />
                </View>
            </ScrollView>

            {/* Pager. Web has no equivalent because its list sits permanently
                beside the detail pane, so the next voicemail is one click away;
                here the list is a route away. Newest-first, so Newer is up. */}
            {prevId != null || nextId != null ? (
                <View className="flex-row border-t border-border">
                    <PagerButton
                        label="Newer"
                        icon={<ArrowUp size={16} color={colors.foreground} />}
                        targetId={prevId}
                        onPress={goTo}
                        testID="reply-pager-newer"
                    />
                    <View className="w-px bg-border" />
                    <PagerButton
                        label="Older"
                        icon={<ArrowDown size={16} color={colors.foreground} />}
                        targetId={nextId}
                        onPress={goTo}
                        testID="reply-pager-older"
                    />
                </View>
            ) : null}

            {/* Offers notifications once the user has actually listened to a
                voicemail. Self-gating: renders nothing unless the OS prompt is
                still available and the offer has never been answered. */}
            <PushPrimer armed={hasPlayed} />

            <ReplyActionSheet
                reply={isSheetOpen ? reply : null}
                onClose={() => setIsSheetOpen(false)}
                onMarkUnread={handleMarkUnread}
                onStatusChange={(replyId, next) =>
                    replyStatus.mutate({ replyId, status: next })
                }
            />
        </View>
    );
}

/**
 * One half of the pager. Rendered disabled rather than hidden at the ends of the
 * list so the footer keeps its geometry — a control that disappears under the
 * thumb is worse than one that is visibly unavailable.
 */
function PagerButton({
    label,
    icon,
    targetId,
    onPress,
    testID,
}: {
    label: string;
    icon: React.ReactNode;
    targetId: string | null;
    onPress: (replyId: string) => void;
    testID: string;
}) {
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: targetId == null }}
            disabled={targetId == null}
            onPress={() => targetId != null && onPress(targetId)}
            className={
                targetId == null
                    ? 'flex-1 flex-row items-center justify-center gap-2 py-4 opacity-40'
                    : 'flex-1 flex-row items-center justify-center gap-2 py-4 active:bg-accent/10'
            }
            testID={testID}
        >
            {icon}
            <Text className="text-sm font-medium text-foreground">{label}</Text>
        </Pressable>
    );
}
