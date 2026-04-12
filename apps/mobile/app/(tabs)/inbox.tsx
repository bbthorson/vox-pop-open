import { View, Text, StyleSheet, FlatList, TouchableOpacity, Alert } from 'react-native';
import { useState, useMemo } from 'react';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import type { PromptView } from '@vox-pop/shared';
import { promptService } from '../../src/services/prompts';
import { usePromptStatus } from '../../src/hooks/usePromptStatus';
import { useAuth } from '../../src/context/AuthContext';
import { FilterTabs } from '../../src/components/FilterTabs';
import { SkeletonList } from '../../src/components/SkeletonLoader';
import SearchBar from '../../src/components/SearchBar';
import EmptyState from '../../src/components/EmptyState';
import { Mic, AlertCircle, Archive, RotateCcw, Trash2, MoreVertical } from 'lucide-react-native';
import { colors, radius, fonts, spacing } from '../../src/theme';

const FILTER_OPTIONS = [
    { label: 'All', value: 'all' },
    { label: 'Live', value: 'live' },
    { label: 'Archived', value: 'archived' },
];

export default function InboxScreen() {
    const { user } = useAuth();
    const router = useRouter();
    const [filter, setFilter] = useState('all');
    const [search, setSearch] = useState('');
    const [openMenuId, setOpenMenuId] = useState<string | null>(null);

    const { data: prompts = [], isLoading, error, refetch } = useQuery({
        queryKey: ['prompts'],
        queryFn: () => promptService.getMyPrompts(),
        enabled: !!user,
    });

    const { statusMutation, deleteMutation } = usePromptStatus();

    const filteredPrompts = useMemo(() => {
        let result = [...prompts];

        // Filter
        if (filter === 'live') {
            result = result.filter((p) => p.record.status !== 'archived');
        } else if (filter === 'archived') {
            result = result.filter((p) => p.record.status === 'archived');
        }

        // Search
        if (search.trim()) {
            const q = search.toLowerCase();
            result = result.filter(
                (p) =>
                    p.record.title?.toLowerCase().includes(q) ||
                    p.record.description?.toLowerCase().includes(q),
            );
        }

        return result;
    }, [prompts, filter, search]);

    const handlePress = (prompt: PromptView) => {
        setOpenMenuId(null);
        router.push(`/prompts/${prompt.record.id}`);
    };

    const handleArchive = (promptId: string) => {
        setOpenMenuId(null);
        statusMutation.mutate({ promptId, status: 'archived' });
    };

    const handleActivate = (promptId: string) => {
        setOpenMenuId(null);
        statusMutation.mutate({ promptId, status: 'live' });
    };

    const handleDelete = (promptId: string) => {
        setOpenMenuId(null);
        Alert.alert('Delete Prompt', 'This will permanently delete this prompt and all its replies.', [
            { text: 'Cancel', style: 'cancel' },
            {
                text: 'Delete',
                style: 'destructive',
                onPress: () => deleteMutation.mutate(promptId),
            },
        ]);
    };

    const formatDate = (date: unknown) => {
        if (date instanceof Date) return date.toLocaleDateString();
        if (typeof date === 'string') return new Date(date).toLocaleDateString();
        return '';
    };

    if (isLoading) {
        return (
            <View style={styles.container}>
                <SkeletonList count={6} type="prompt" />
            </View>
        );
    }

    return (
        <View style={styles.container}>
            <SearchBar
                value={search}
                onChangeText={setSearch}
                placeholder="Search prompts..."
            />
            <FilterTabs options={FILTER_OPTIONS} value={filter} onChange={setFilter} />

            <FlatList
                data={filteredPrompts}
                keyExtractor={(item) => item.record.id}
                renderItem={({ item }) => {
                    const replyCount = item.replyCount || 0;
                    const isArchived = item.record.status === 'archived';
                    const menuOpen = openMenuId === item.record.id;

                    return (
                        <TouchableOpacity
                            style={[styles.item, isArchived && styles.itemArchived]}
                            onPress={() => handlePress(item)}
                            activeOpacity={0.7}
                        >
                            <View style={styles.itemHeader}>
                                <Text style={styles.title} numberOfLines={1}>{item.record.title}</Text>
                                <View style={styles.headerRight}>
                                    {isArchived && (
                                        <View style={styles.statusBadge}>
                                            <Text style={styles.statusBadgeText}>Archived</Text>
                                        </View>
                                    )}
                                    {replyCount > 0 && (
                                        <View style={styles.badge}>
                                            <Text style={styles.badgeText}>{replyCount}</Text>
                                        </View>
                                    )}
                                    <TouchableOpacity
                                        onPress={(e) => {
                                            e.stopPropagation?.();
                                            setOpenMenuId(menuOpen ? null : item.record.id);
                                        }}
                                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                                        style={styles.menuButton}
                                    >
                                        <MoreVertical size={16} color={colors.mutedForeground} />
                                    </TouchableOpacity>
                                </View>
                            </View>
                            {item.record.description ? (
                                <Text style={styles.description} numberOfLines={2}>{item.record.description}</Text>
                            ) : null}
                            <View style={styles.meta}>
                                <Text style={styles.metaText}>
                                    {replyCount} {replyCount === 1 ? 'reply' : 'replies'}
                                </Text>
                                <Text style={styles.metaText}>{formatDate(item.record.createdAt)}</Text>
                            </View>

                            {/* Action menu */}
                            {menuOpen && (
                                <View style={styles.menu}>
                                    {isArchived ? (
                                        <TouchableOpacity style={styles.menuItem} onPress={() => handleActivate(item.record.id)}>
                                            <RotateCcw size={16} color={colors.foreground} />
                                            <Text style={styles.menuItemText}>Activate</Text>
                                        </TouchableOpacity>
                                    ) : (
                                        <TouchableOpacity style={styles.menuItem} onPress={() => handleArchive(item.record.id)}>
                                            <Archive size={16} color={colors.foreground} />
                                            <Text style={styles.menuItemText}>Archive</Text>
                                        </TouchableOpacity>
                                    )}
                                    <TouchableOpacity style={styles.menuItem} onPress={() => handleDelete(item.record.id)}>
                                        <Trash2 size={16} color={colors.destructive} />
                                        <Text style={[styles.menuItemText, { color: colors.destructive }]}>Delete</Text>
                                    </TouchableOpacity>
                                </View>
                            )}
                        </TouchableOpacity>
                    );
                }}
                ListEmptyComponent={
                    error ? (
                        <View style={styles.errorContainer}>
                            <AlertCircle size={32} color={colors.destructive} />
                            <Text style={styles.errorText}>Failed to load prompts.</Text>
                            <TouchableOpacity style={styles.retryButton} onPress={() => refetch()}>
                                <Text style={styles.retryText}>Retry</Text>
                            </TouchableOpacity>
                        </View>
                    ) : (
                        <EmptyState
                            icon={Mic}
                            title="No prompts yet"
                            description="Create your first voice prompt and start collecting audio responses from your audience"
                            action={{
                                label: 'Create a Prompt',
                                onPress: () => router.push('/new-prompt'),
                            }}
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
    item: { padding: 16, borderBottomWidth: 1, borderBottomColor: colors.borderLight },
    itemArchived: { opacity: 0.6 },
    itemHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
    headerRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    title: { fontSize: fonts.md, fontWeight: '600', color: colors.foreground, flex: 1, marginRight: 8 },
    statusBadge: { backgroundColor: colors.muted, paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.sm },
    statusBadgeText: { fontSize: fonts.xs, color: colors.mutedForeground },
    badge: { backgroundColor: colors.primary, borderRadius: radius.full, minWidth: 24, height: 24, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 8 },
    badgeText: { color: colors.white, fontSize: fonts.xs, fontWeight: '700' },
    menuButton: { padding: 4 },
    description: { fontSize: fonts.sm, color: colors.mutedForeground, marginBottom: 8 },
    meta: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 },
    metaText: { fontSize: fonts.xs, color: colors.mutedForeground },
    menu: {
        position: 'absolute',
        top: 40,
        right: 16,
        backgroundColor: colors.background,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: colors.border,
        paddingVertical: 4,
        minWidth: 140,
        zIndex: 50,
        elevation: 8,
        shadowColor: colors.shadow,
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.15,
        shadowRadius: 8,
    },
    menuItem: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 10, gap: 8 },
    menuItemText: { fontSize: fonts.sm, color: colors.foreground },
    errorContainer: { alignItems: 'center', paddingVertical: 60, paddingHorizontal: spacing.lg },
    errorText: { fontSize: fonts.sm, color: colors.mutedForeground, textAlign: 'center', marginTop: 12, marginBottom: 16 },
    retryButton: { paddingHorizontal: 20, paddingVertical: 10, borderRadius: radius.md, borderWidth: 1, borderColor: colors.primary },
    retryText: { color: colors.primary, fontSize: fonts.sm, fontWeight: '600' },
});
