import { formatRelative } from '@vox-pop/ui/lib/utils/format-relative';
import { useRouter } from 'expo-router';
import { Inbox as InboxIcon } from 'lucide-react-native';
import { useCallback } from 'react';
import { FlatList, RefreshControl } from 'react-native';
import { Avatar } from '@/components/Avatar';
import { DashboardListRow } from '@/components/DashboardListRow';
import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/Skeleton';
import type { InboxRow } from '@/db';
import { useInboxFeed } from '@/hooks/use-inbox';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { formatDuration } from '@/lib/format';
import { Text, View } from '@/tw';

/**
 * Inbox tab — voicemail (spec § 2, § 10).
 *
 * Each row is an Antiphony reply post captured by the shipped call pipeline:
 * the owner's live prompt greeted the caller, and their message landed here.
 * Backed by `GET /api/v1/replies/feed` — the same endpoint the web dashboard's
 * Replies tab reads, so the two surfaces cannot disagree about the inbox.
 *
 * Rows render through `DashboardListRow`, the port of web's row component, so
 * an inbox row here and a reply row on the dashboard are recognisably the same
 * object. What differs is density and the absence of a detail pane: web selects
 * into a split view, mobile pushes a route.
 */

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
    const { rows, isLoading, isFetching, isError, refetch } = useInboxFeed();

    const onRefresh = useCallback(() => {
        void refetch();
    }, [refetch]);

    const renderItem = useCallback(
        ({ item }: { item: InboxRow }) => {
            const label = item.caller_label || item.caller_uid || 'Unknown caller';
            // `summary` is the AI pass and lands after the transcript, so
            // preferring it means the row sharpens as enrichment completes
            // rather than changing shape.
            const preview = item.summary || item.transcript || 'Voicemail';
            const when = formatRelative(item.created_at);

            return (
                <DashboardListRow
                    emphasis={item.is_unread ? 'unread' : 'default'}
                    onSelect={() => router.push(`/replies/${item.id}`)}
                    leftSlot={<Avatar name={label} size={40} />}
                    title={label}
                    metaLine={
                        <Text className="text-sm text-muted-foreground" numberOfLines={2}>
                            {preview}
                        </Text>
                    }
                    rightSlot={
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
                    }
                    testID={`inbox-row-${item.id}`}
                />
            );
        },
        [router],
    );

    // Only block on the skeleton when there is genuinely nothing to show. With
    // a warm cache the list paints immediately and refreshes underneath.
    if (isLoading && rows.length === 0) {
        return (
            <View className="flex-1 bg-background">
                <FeedSkeleton />
            </View>
        );
    }

    return (
        <View className="flex-1 bg-background">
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
                refreshControl={
                    <RefreshControl
                        refreshing={isFetching && rows.length > 0}
                        onRefresh={onRefresh}
                        tintColor={colors.mutedForeground}
                    />
                }
                ListEmptyComponent={
                    <EmptyState
                        icon={InboxIcon}
                        title={isError ? "Couldn't load your inbox" : 'No voicemails yet'}
                        description={
                            isError
                                ? 'Check your connection and pull to refresh.'
                                : 'Missed calls that divert to Vox Pop show up here.'
                        }
                        action={isError ? { label: 'Try again', onPress: onRefresh } : undefined}
                    />
                }
            />
        </View>
    );
}
