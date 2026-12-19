import { REPLY_VIEW_OPTIONS, type ReplyFeedView } from '@vox-pop/shared/types/replies';
import { formatRelative } from '@vox-pop/ui/lib/utils/format-relative';
import { useRouter } from 'expo-router';
import { Inbox as InboxIcon, MoreVertical, Search as SearchIcon } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl } from 'react-native';
import { Avatar } from '@/components/Avatar';
import { DashboardListRow } from '@/components/DashboardListRow';
import { EmptyState } from '@/components/EmptyState';
import { PanelFilter, type PanelFilterControl } from '@/components/PanelFilter';
import { PanelSearch } from '@/components/PanelSearch';
import { PanelHeader } from '@/components/PanelHeader';
import { ReplyActionSheet } from '@/components/ReplyActionSheet';
import { Skeleton } from '@/components/Skeleton';
import { StatusBadge } from '@/components/StatusBadge';
import type { InboxRow } from '@/db';
import { useInboxFeed, useMarkUnread, useReplySearch, useReplyStatus } from '@/hooks/use-inbox';
import { usePrompts } from '@/hooks/use-prompts';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { formatDuration } from '@/lib/format';
import { DEFAULT_INBOX_FILTERS, type InboxFilters } from '@/services/inbox-query';
import { Pressable, Text, View } from '@/tw';

/**
 * Inbox tab — voicemail (spec § 2, § 10).
 *
 * Each row is an Antiphony reply post captured by the shipped call pipeline:
 * the owner's live prompt greeted the caller, and their message landed here.
 * Backed by `GET /api/v1/replies/feed` and `/replies/search` — the same
 * endpoints the web dashboard's Replies tab reads, so the two surfaces cannot
 * disagree about the inbox, nor about what a filter means.
 *
 * Rows render through `DashboardListRow`, the port of web's row component, so
 * an inbox row here and a reply row on the dashboard are recognisably the same
 * object. What differs is density and the absence of a detail pane: web selects
 * into a split view, mobile pushes a route.
 *
 * **Three controls, matching web's.** The composed view picker (unread / live /
 * archived / all, from the shared `REPLY_VIEW_OPTIONS`), a prompt scope, and
 * search. There is deliberately **no sort control**: the feed can only be
 * served newest-first today — Antiphony's `GET /posts` has no `order` param —
 * so a toggle would be dead UI. See tech-debt #9, archived to
 * docs/archive/tech-debt-resolved-2026H1.md.
 *
 * Header and controls sit OUTSIDE the `FlatList` rather than in its
 * `ListHeaderComponent`, so the filter you are using doesn't scroll away from
 * the results it is filtering.
 */

/** Sentinel for "don't scope to a prompt". Post ids are TIDs, never this. */
const ALL_PROMPTS = 'all';

/** What an empty list means, which depends on why it's empty. */
interface EmptyCopy {
    title: string;
    description: string;
}

/**
 * Six ways to have no rows, and they are not interchangeable — "no matches"
 * and "you're offline" ask the user to do different things. Pulled out of the
 * JSX because as nested ternaries these were unreadable.
 *
 * Search is checked first: while a query is active it is the only thing the
 * list is answering, so a stale feed error must not speak for it.
 */
function emptyStateCopy(state: {
    isSearchMode: boolean;
    isSearching: boolean;
    isError: boolean;
    hasActiveFilters: boolean;
}): EmptyCopy {
    if (state.isSearchMode) {
        if (state.isSearching) return { title: 'Searching…', description: 'One moment.' };
        // Search is the one read with no offline answer — the server scans a
        // window the device may not have cached, so there is nothing honest to
        // fall back to. Say that rather than claiming there were no matches.
        if (state.isError) {
            return {
                title: "Couldn't search",
                description: 'Search needs a connection. Check yours and try again.',
            };
        }
        return { title: 'No matches', description: 'Try a different search term.' };
    }
    if (state.isError) {
        return {
            title: "Couldn't load your inbox",
            description: 'Check your connection and pull to refresh.',
        };
    }
    if (state.hasActiveFilters) {
        return {
            title: 'No matching voicemails',
            description: 'Adjust the filters above to see more.',
        };
    }
    return {
        title: 'No voicemails yet',
        description: 'Missed calls that divert to Vox Pop show up here.',
    };
}

/** Skeleton rows shown only on a cold open with nothing cached. */
function FeedSkeleton() {
    return (
        <View className="p-4">
            {[0, 1, 2, 3, 4].map((i) => (
                <View key={i} className="mb-6 flex-row items-center gap-4">
                    <Skeleton className="h-10 w-10 rounded-full" />
                    <View className="flex-1 gap-2">
                        <Skeleton className="h-4 w-1/2" />
                        <Skeleton className="h-3 w-3/4" />
                    </View>
                </View>
            ))}
        </View>
    );
}

export default function InboxScreen() {
    const router = useRouter();
    const colors = useThemeColors();

    const [filters, setFilters] = useState<InboxFilters>(DEFAULT_INBOX_FILTERS);
    const [searchQuery, setSearchQuery] = useState('');
    // Owned here, not inside PanelSearch, so the filter pickers can be
    // genuinely unmounted while search is open — see PanelSearch's note.
    const [searchOpen, setSearchOpen] = useState(false);

    // The row whose action sheet is open, held as the row itself so the sheet's
    // items reflect that voicemail's read-state and status. One sheet for the
    // whole list: a `Modal` per row would mean 50 mounted modals.
    const [actionRow, setActionRow] = useState<InboxRow | null>(null);
    const markUnread = useMarkUnread();
    const replyStatus = useReplyStatus();

    const feed = useInboxFeed(filters);
    const search = useReplySearch(searchQuery, filters);
    // Prompts power the scope picker only; a failure here leaves the picker
    // hidden rather than breaking the inbox, which is why the error is unread.
    const { data: prompts } = usePrompts();

    // Search results replace the feed wholesale while a query is active, the
    // same swap `ReplyFeedPanel` makes on web. They're the same row shape (both
    // come out of `inbox_cache`), so the list below doesn't branch.
    const rows = search.isSearchMode ? search.results : feed.rows;
    const isError = search.isSearchMode ? search.isError : feed.isError;

    // Web shows the prompt affordance only for accounts with more than one
    // prompt — a single-prompt owner has nothing to choose between, and the
    // control would just be a widget that always says the same thing.
    const promptOptions = useMemo(() => {
        const items = prompts ?? [];
        if (items.length < 2) return null;
        return [
            { value: ALL_PROMPTS, label: 'All prompts' },
            ...items.map((prompt) => ({ value: prompt.id, label: prompt.title })),
        ];
    }, [prompts]);

    const listControls = useMemo<PanelFilterControl[]>(() => {
        const controls: PanelFilterControl[] = [
            {
                id: 'reply-view-select',
                label: 'View',
                value: filters.view,
                onChange: (value) =>
                    setFilters((prev) => ({ ...prev, view: value as ReplyFeedView })),
                options: REPLY_VIEW_OPTIONS,
            },
        ];
        if (promptOptions != null) {
            controls.push({
                id: 'reply-prompt-select',
                label: 'Prompt',
                value: filters.promptId ?? ALL_PROMPTS,
                onChange: (value) =>
                    setFilters((prev) => ({
                        ...prev,
                        promptId: value === ALL_PROMPTS ? null : value,
                    })),
                options: promptOptions,
            });
        }
        return controls;
    }, [filters.view, filters.promptId, promptOptions]);

    const hasActiveFilters = filters.view !== 'live' || filters.promptId != null;

    // Reads the labels back off the same descriptors that drive the pickers, so
    // the text shown while they are hidden cannot drift from what they say. On
    // a multi-prompt account this is "Live · All prompts"; on a single-prompt
    // one, just "Live".
    const searchScopeLabel = useMemo(
        () =>
            listControls
                .map((c) => c.options.find((o) => o.value === c.value)?.label ?? c.value)
                .join(' · '),
        [listControls],
    );

    const onRefresh = useCallback(() => {
        void feed.refetch();
    }, [feed]);

    const onEndReached = useCallback(() => {
        // Search returns a single bounded result set — there is no cursor to
        // follow, so scrolling to the bottom of it must not page the feed.
        if (search.isSearchMode) return;
        feed.fetchNextPage();
    }, [search.isSearchMode, feed]);

    const renderItem = useCallback(
        ({ item }: { item: InboxRow }) => {
            const label = item.caller_label || item.caller_uid || 'Unknown caller';
            // `summary` is the AI pass and lands after the transcript, so
            // preferring it means the row sharpens as enrichment completes
            // rather than changing shape.
            const preview = item.summary || item.transcript || 'Voicemail';
            const when = formatRelative(item.created_at);

            const isArchived = item.status === 'archived';

            return (
                <DashboardListRow
                    // Archived rows are dimmed, matching web's treatment — they
                    // are only on screen because a filter asked for them.
                    emphasis={isArchived ? 'subtle' : item.is_unread ? 'unread' : 'default'}
                    onSelect={() => router.push(`/replies/${item.id}`)}
                    leftSlot={<Avatar name={label} size={40} />}
                    title={label}
                    // Only in the views that mix statuses — in "Archived"
                    // every row carries it and the badge says nothing.
                    titleBadges={
                        isArchived && filters.view === 'all' ? (
                            <StatusBadge status="archived" />
                        ) : undefined
                    }
                    metaLine={
                        <Text className="text-sm text-muted-foreground" numberOfLines={2}>
                            {preview}
                        </Text>
                    }
                    rightSlot={
                        <>
                            <View className="items-end gap-1">
                                {when != null ? (
                                    <Text className="text-xs text-muted-foreground">{when}</Text>
                                ) : null}
                                {item.duration_ms != null ? (
                                    <Text className="text-xs text-muted-foreground">
                                        {formatDuration(item.duration_ms)}
                                    </Text>
                                ) : null}
                            </View>
                            {/* Always visible. Web reveals its trigger on hover
                                and had to special-case coarse pointers; there is
                                no hover to reveal on, so it simply stays. The
                                nested Pressable wins the touch over the row, so
                                opening the menu does not also open the
                                voicemail. */}
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`Actions for ${label}`}
                                onPress={() => setActionRow(item)}
                                hitSlop={8}
                                className="rounded-full p-1.5 active:bg-accent/10"
                                testID={`inbox-row-actions-${item.id}`}
                            >
                                <MoreVertical size={18} color={colors.mutedForeground} />
                            </Pressable>
                        </>
                    }
                    testID={`inbox-row-${item.id}`}
                />
            );
        },
        [router, colors.mutedForeground, filters.view],
    );

    // Only block on the skeleton when there is genuinely nothing to show. With
    // a warm cache the list paints immediately and refreshes underneath.
    if (feed.isLoading && feed.rows.length === 0 && !search.isSearchMode) {
        return (
            <View className="flex-1 bg-background">
                <FeedSkeleton />
            </View>
        );
    }

    return (
        <View className="flex-1 bg-background">
            {/* No `title`: the tab navigator's header already says "Inbox", so
                repeating it would spend a scarce row on nothing — the width
                goes to the pickers instead, which on a multi-prompt account
                are two. */}
            <PanelHeader
                left={
                    <PanelSearch
                        open={searchOpen}
                        onOpenChange={setSearchOpen}
                        value={searchQuery}
                        onChange={setSearchQuery}
                        label="Search Inbox"
                    />
                }
                right={
                    searchOpen
                        ? undefined
                        : listControls.map((control) => (
                              <PanelFilter key={control.id} control={control} />
                          ))
                }
            />

            {/* Opening search hides the pickers, but search is still scoped by
                them — `useReplySearch` takes the same `filters` object the feed
                does. Hiding a control that keeps narrowing the results would be
                a lie, so the scope comes back as text for exactly as long as
                the pickers are gone. */}
            {search.isSearchMode ? (
                <View className="border-b border-border px-4 py-1.5">
                    <Text className="text-xs text-muted-foreground" testID="reply-search-scope">
                        {search.isSearching
                            ? 'Searching…'
                            : `${rows.length} ${rows.length === 1 ? 'result' : 'results'}`}
                        {' · '}
                        {searchScopeLabel}
                    </Text>
                </View>
            ) : null}

            {/* A failed refresh is not an empty inbox — keep the cached rows on
                screen and say so, rather than replacing them with an error. */}
            {isError && rows.length > 0 ? (
                <View className="bg-muted px-4 py-2">
                    <Text className="text-xs text-muted-foreground">
                        Showing saved voicemails — couldn&apos;t reach the server.
                    </Text>
                </View>
            ) : null}

            <FlatList
                data={rows}
                keyExtractor={(r) => r.id}
                renderItem={renderItem}
                onEndReached={onEndReached}
                // Fire a page ahead of the actual end: pulling 50 replies over
                // cellular takes long enough that waiting for the last row
                // would show a spinner every time.
                onEndReachedThreshold={0.5}
                refreshControl={
                    <RefreshControl
                        refreshing={feed.isFetching && rows.length > 0}
                        onRefresh={onRefresh}
                        tintColor={colors.mutedForeground}
                    />
                }
                ListFooterComponent={
                    feed.isFetchingNextPage && !search.isSearchMode ? (
                        <View className="items-center py-4">
                            <ActivityIndicator color={colors.mutedForeground} />
                        </View>
                    ) : undefined
                }
                ListEmptyComponent={
                    <EmptyState
                        icon={search.isSearchMode ? SearchIcon : InboxIcon}
                        {...emptyStateCopy({
                            isSearchMode: search.isSearchMode,
                            isSearching: search.isSearching,
                            isError,
                            hasActiveFilters,
                        })}
                        // Retry is feed-only: search re-runs itself the moment
                        // the query changes, and a button that refetches the
                        // feed behind a search result would look like it did
                        // nothing.
                        action={
                            isError && !search.isSearchMode
                                ? { label: 'Try again', onPress: onRefresh }
                                : undefined
                        }
                    />
                }
            />

            <ReplyActionSheet
                reply={actionRow}
                onClose={() => setActionRow(null)}
                onMarkUnread={(replyId) => markUnread.mutate(replyId)}
                onStatusChange={(replyId, status) => replyStatus.mutate({ replyId, status })}
            />
        </View>
    );
}
