import { PEOPLE_SORT_OPTIONS, type PeopleSortKey } from '@vox-pop/shared/types/people';
import { formatRelative } from '@vox-pop/ui/lib/utils/format-relative';
import { useRouter } from 'expo-router';
import { BookUser, ChevronRight, Phone, Search as SearchIcon, UserCircle } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, RefreshControl } from 'react-native';
import { Avatar } from '@/components/Avatar';
import { DashboardListRow } from '@/components/DashboardListRow';
import { EmptyState } from '@/components/EmptyState';
import { PanelFilter, type PanelFilterControl } from '@/components/PanelFilter';
import { PanelSearch } from '@/components/PanelSearch';
import { PanelHeader } from '@/components/PanelHeader';
import { Skeleton } from '@/components/Skeleton';
import { usePeople } from '@/hooks/use-people';
import { useThemeColors } from '@/hooks/use-theme-colors';
import {
    deviceName,
    filterPersonRows,
    personAvatarUri,
    personPhone,
    relationshipLabel,
    sortPersonRows,
    type PersonRow,
} from '@/services/people-wire';
import { Pressable, Text, View } from '@/tw';

/**
 * Relationships tab — the people behind the voicemails.
 *
 * Backed by `GET /api/v1/people`, the same audience rollup the web dashboard's
 * Relationships tab reads, rendered through `DashboardListRow` so a person row
 * here and on the dashboard are recognisably the same object. Sort options come
 * from the shared `PEOPLE_SORT_OPTIONS`, so "Most Active" cannot mean two things.
 *
 * **This tab used to read the device's local `contacts` table.** It is now the
 * audience list, named by the address book where the two resolve to the same
 * person — the full decision, and why it is a join rather than a replacement, is
 * in `services/people-wire.ts`. The address book keeps its own surface behind the
 * icon in the header: `app/contacts/`, with the lifecycle, the Attic and FTS
 * search that live there.
 *
 * Search and sort are client-side over the whole roster, matching web's
 * `PeopleListPanel` — the endpoint returns every person in one response (it is a
 * rollup, not a feed), so a server round-trip per keystroke would buy nothing.
 */

/** Skeleton rows for a cold open. There is no local roster to paint instead. */
function PeopleSkeleton() {
    return (
        <View className="p-4">
            {[0, 1, 2, 3, 4].map((i) => (
                <View key={i} className="mb-6 flex-row items-center gap-4">
                    <Skeleton className="h-10 w-10 rounded-full" />
                    <View className="flex-1 gap-2">
                        <Skeleton className="h-4 w-1/2" />
                        <Skeleton className="h-3 w-1/3" />
                    </View>
                </View>
            ))}
        </View>
    );
}

/** What an empty list means, which depends on why it's empty. */
function emptyCopy(state: { hasQuery: boolean; isError: boolean }) {
    if (state.hasQuery) {
        return { title: 'No matches', description: 'Try a different name or number.' };
    }
    if (state.isError) {
        return {
            title: "Couldn't load your relationships",
            description:
                // Deliberately specific: the address book IS available offline,
                // on its own surface, and saying so is more useful than a
                // generic failure.
                'This list needs a connection. Your address book is still available from the icon above.',
        };
    }
    return {
        title: 'Your people live here',
        description:
            'Anyone who leaves you a voicemail or answers a prompt shows up here, with their history, your notes and your tags.',
    };
}

export default function RelationshipsScreen() {
    const router = useRouter();
    const colors = useThemeColors();
    const [sortBy, setSortBy] = useState<PeopleSortKey>('recent');
    const [query, setQuery] = useState('');
    // Owned here, not inside PanelSearch, so the trailing controls can be
    // genuinely unmounted while search is open — see PanelSearch's note.
    const [searchOpen, setSearchOpen] = useState(false);

    const { rows, isLoading, isFetching, isError, refetch } = usePeople();

    const visible = useMemo(
        () => sortPersonRows(filterPersonRows(rows, query), sortBy),
        [rows, query, sortBy],
    );

    const sortControl = useMemo<PanelFilterControl>(
        () => ({
            id: 'people-sort-select',
            label: 'Sort',
            value: sortBy,
            onChange: (value) => setSortBy(value as PeopleSortKey),
            options: PEOPLE_SORT_OPTIONS,
        }),
        [sortBy],
    );

    const onRefresh = useCallback(() => {
        void refetch();
    }, [refetch]);

    const renderItem = useCallback(
        ({ item }: { item: PersonRow }) => {
            const label = relationshipLabel(item);
            const phone = personPhone(item);
            const replies = item.person.totalReplies;
            const when = formatRelative(item.person.lastReplyDate);

            return (
                <DashboardListRow
                    onSelect={() => router.push(`/people/${item.person.profile.id}`)}
                    leftSlot={
                        <Avatar uri={personAvatarUri(item)} name={label} size={40} />
                    }
                    title={label}
                    metaLine={
                        <View className="flex-row items-center gap-2">
                            {item.person.profile.bluesky != null && (
                                <>
                                    <Text className="text-sm text-muted-foreground" numberOfLines={1}>
                                        @{item.person.profile.bluesky.handle}
                                    </Text>
                                    <Text className="text-sm text-muted-foreground">·</Text>
                                </>
                            )}
                            {phone != null && (
                                <>
                                    <Phone size={12} color={colors.mutedForeground} />
                                    <Text className="text-sm text-muted-foreground">{phone}</Text>
                                    <Text className="text-sm text-muted-foreground">·</Text>
                                </>
                            )}
                            <Text className="text-sm text-muted-foreground">
                                {replies === 1 ? '1 reply' : `${replies} replies`}
                            </Text>
                            {/* Says where the name came from. Without it a row
                                named from the address book looks like the server
                                knows something it is not allowed to know. */}
                            {deviceName(item) !== '' && !item.person.viewerDisplayName && (
                                <BookUser size={12} color={colors.mutedForeground} />
                            )}
                        </View>
                    }
                    rightSlot={
                        <>
                            {when != null && (
                                <Text className="text-xs text-muted-foreground">{when}</Text>
                            )}
                            <ChevronRight size={16} color={colors.mutedForeground} />
                        </>
                    }
                    testID={`person-row-${item.person.profile.id}`}
                />
            );
        },
        [router, colors.mutedForeground],
    );

    if (isLoading && rows.length === 0) {
        return (
            <View className="flex-1 bg-background">
                <PeopleSkeleton />
            </View>
        );
    }

    return (
        <View className="flex-1 bg-background">
            {/* No `title`: the tab navigator's header already says
                "Relationships". */}
            {/* No `title`: the tab navigator's header already says
                "Relationships", so repeating it would spend a scarce row on
                nothing. The sort picker and the address-book action share the
                trailing slot, and both stand down while search is open. */}
            <PanelHeader
                left={
                    <PanelSearch
                        open={searchOpen}
                        onOpenChange={setSearchOpen}
                        value={query}
                        onChange={setQuery}
                        label="Search Relationships"
                    />
                }
                right={
                    searchOpen ? undefined : (
                        <>
                            <PanelFilter control={sortControl} />
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="Address book"
                                onPress={() => router.push('/contacts')}
                                hitSlop={12}
                                className="rounded-full p-1.5 active:bg-accent/10"
                                testID="open-address-book"
                            >
                                <BookUser size={20} color={colors.foreground} />
                            </Pressable>
                        </>
                    )
                }
            />

            {/* A failed refresh is not an empty roster — keep what is on screen
                and say so, the same way the inbox does. */}
            {isError && rows.length > 0 && (
                <View className="bg-muted px-4 py-2">
                    <Text className="text-xs text-muted-foreground">
                        Showing the last list loaded — couldn&apos;t reach the server.
                    </Text>
                </View>
            )}

            <FlatList
                data={visible}
                keyExtractor={(row) => row.person.profile.id}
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
                        icon={query ? SearchIcon : UserCircle}
                        {...emptyCopy({ hasQuery: query.trim().length > 0, isError })}
                        action={
                            isError && !query ? { label: 'Try again', onPress: onRefresh } : undefined
                        }
                    />
                }
            />
        </View>
    );
}
