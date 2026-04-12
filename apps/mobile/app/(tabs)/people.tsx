import { View, Text, StyleSheet, FlatList, TouchableOpacity, Image } from 'react-native';
import { useState, useMemo } from 'react';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { peopleService, type EnrichedReplier } from '../../src/services/people';
import { Users, ChevronRight, AlertCircle } from 'lucide-react-native';
import SearchBar from '../../src/components/SearchBar';
import { SortPills } from '../../src/components/SortPills';
import { SkeletonList } from '../../src/components/SkeletonLoader';
import EmptyState from '../../src/components/EmptyState';
import { colors, radius, fonts, spacing } from '../../src/theme';

const SORT_OPTIONS = [
    { label: 'Recent', value: 'recent' },
    { label: 'Most Active', value: 'active' },
    { label: 'A–Z', value: 'alpha' },
];

export default function PeopleScreen() {
    const [search, setSearch] = useState('');
    const [sort, setSort] = useState('recent');
    const router = useRouter();

    const { data: people = [], isLoading, error, refetch } = useQuery({
        queryKey: ['people'],
        queryFn: () => peopleService.getPeopleList(),
    });

    const filteredPeople = useMemo(() => {
        let result = [...people];

        // Search filter
        if (search.trim()) {
            const q = search.toLowerCase();
            result = result.filter(
                (p) =>
                    p.displayName?.toLowerCase().includes(q) ||
                    p.handle?.toLowerCase().includes(q),
            );
        }

        // Sort
        switch (sort) {
            case 'recent':
                result.sort((a, b) => new Date(b.lastReplyDate).getTime() - new Date(a.lastReplyDate).getTime());
                break;
            case 'active':
                result.sort((a, b) => b.replyCount - a.replyCount);
                break;
            case 'alpha':
                result.sort((a, b) => (a.displayName || a.handle).localeCompare(b.displayName || b.handle));
                break;
        }

        return result;
    }, [people, search, sort]);

    const handlePress = (person: EnrichedReplier) => {
        router.push(`/people/${person.handle}`);
    };

    const formatDate = (dateStr: string) => {
        const d = new Date(dateStr);
        return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    };

    if (isLoading) {
        return (
            <View style={styles.container}>
                <SkeletonList count={8} type="list" />
            </View>
        );
    }

    return (
        <View style={styles.container}>
            <SearchBar
                value={search}
                onChangeText={setSearch}
                placeholder="Search contacts..."
            />
            <SortPills options={SORT_OPTIONS} value={sort} onChange={setSort} />

            <FlatList
                data={filteredPeople}
                keyExtractor={(item) => item.handle}
                renderItem={({ item }) => (
                    <TouchableOpacity
                        style={styles.item}
                        onPress={() => handlePress(item)}
                        activeOpacity={0.7}
                    >
                        {item.avatarUrl ? (
                            <Image source={{ uri: item.avatarUrl }} style={styles.avatar} />
                        ) : (
                            <View style={[styles.avatar, styles.avatarPlaceholder]}>
                                <Text style={styles.avatarText}>
                                    {(item.displayName || item.handle).charAt(0).toUpperCase()}
                                </Text>
                            </View>
                        )}
                        <View style={styles.info}>
                            <Text style={styles.name}>{item.displayName || item.handle}</Text>
                            <Text style={styles.meta}>
                                {item.replyCount} {item.replyCount === 1 ? 'reply' : 'replies'} · Last {formatDate(item.lastReplyDate)}
                            </Text>
                        </View>
                        <ChevronRight size={18} color={colors.mutedForeground} />
                    </TouchableOpacity>
                )}
                ListEmptyComponent={
                    error ? (
                        <View style={styles.errorContainer}>
                            <AlertCircle size={32} color={colors.destructive} />
                            <Text style={styles.errorText}>Failed to load contacts.</Text>
                            <TouchableOpacity style={styles.retryButton} onPress={() => refetch()}>
                                <Text style={styles.retryText}>Retry</Text>
                            </TouchableOpacity>
                        </View>
                    ) : (
                        <EmptyState
                            icon={Users}
                            title="No contacts yet"
                            description="People who reply to your prompts will appear here. Share your prompts to start building your audience."
                        />
                    )
                }
                refreshing={isLoading}
                onRefresh={() => refetch()}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    item: { flexDirection: 'row', padding: 16, borderBottomWidth: 1, borderBottomColor: colors.borderLight, alignItems: 'center' },
    avatar: { width: 46, height: 46, borderRadius: 23, marginRight: 14 },
    avatarPlaceholder: { backgroundColor: colors.secondary, justifyContent: 'center', alignItems: 'center' },
    avatarText: { fontSize: 18, fontWeight: 'bold', color: colors.mutedForeground },
    info: { flex: 1 },
    name: { fontSize: fonts.md, fontWeight: '600', color: colors.foreground },
    meta: { fontSize: fonts.xs, color: colors.mutedForeground, marginTop: 2 },
    errorContainer: { alignItems: 'center', paddingVertical: 60, paddingHorizontal: spacing.lg },
    errorText: { fontSize: fonts.sm, color: colors.mutedForeground, textAlign: 'center', marginTop: 12, marginBottom: 16 },
    retryButton: { paddingHorizontal: 20, paddingVertical: 10, borderRadius: radius.md, borderWidth: 1, borderColor: colors.primary },
    retryText: { color: colors.primary, fontSize: fonts.sm, fontWeight: '600' },
});
