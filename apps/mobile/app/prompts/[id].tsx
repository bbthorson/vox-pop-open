import { View, Text, StyleSheet, FlatList, TouchableOpacity, ActivityIndicator, Alert, Modal, Share as RNShare } from 'react-native';
import { useLocalSearchParams, Stack, useRouter } from 'expo-router';
import { useState, useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ReplyView } from '@vox-pop/shared';
import { replyService } from '../../src/services/replies';
import { storageService } from '../../src/services/storage';
import { userService } from '../../src/services/users';
import { useReplyStatus } from '../../src/hooks/useReplyStatus';
import { useBulkActions } from '../../src/hooks/useBulkActions';
import { useDebounce } from '../../src/hooks/useDebounce';
import { ReplyListItem } from '../../src/components/ReplyListItem';
import { FilterTabs } from '../../src/components/FilterTabs';
import { BulkActionBar } from '../../src/components/BulkActionBar';
import { SkeletonList } from '../../src/components/SkeletonLoader';
import RecordingFlow from '../../src/components/RecordingFlow';
import SearchBar from '../../src/components/SearchBar';
import { MessageSquare, AlertCircle, Share2 } from 'lucide-react-native';
import { colors, radius, fonts, spacing } from '../../src/theme';
import EmptyState from '../../src/components/EmptyState';
import { APP_CONFIG } from '../../src/config/app';

const FILTER_OPTIONS = [
    { label: 'All', value: 'all' },
    { label: 'Unread', value: 'unread' },
    { label: 'Archived', value: 'archived' },
];

export default function PromptDetailScreen() {
    const { id } = useLocalSearchParams<{ id: string }>();
    const router = useRouter();

    // Filter and search state
    const [filter, setFilter] = useState('all');
    const [searchText, setSearchText] = useState('');
    const debouncedSearch = useDebounce(searchText, 300);

    // Reply recording state
    const [showRecorder, setShowRecorder] = useState(false);
    const [submitting, setSubmitting] = useState(false);

    // React Query: fetch replies for this prompt directly. Previously
    // this fetched the entire inbox and filtered client-side, which was
    // O(all-replies) per prompt-detail view.
    const { data: promptRepliesRaw = [], isLoading, error, refetch } = useQuery({
        queryKey: ['replies', id],
        queryFn: () => replyService.getRepliesForPrompt(id as string, true),
        enabled: !!id,
    });

    // Fetch user profile for share URL
    const { data: profile } = useQuery({
        queryKey: ['my-profile'],
        queryFn: () => userService.getMyProfile(),
    });

    // Mutations
    const replyStatus = useReplyStatus();
    const bulk = useBulkActions();

    const handleShare = useCallback(async () => {
        const handle = profile?.handle || 'me';
        const url = `${APP_CONFIG.BASE_URL}/@${handle}/${id}`;
        try {
            await RNShare.share({ message: url, url });
        } catch {
            // User cancelled
        }
    }, [profile, id]);

    // Filter + sort replies in-memory. The list comes from /replies?promptId=
    // so no cross-prompt filter is needed.
    const promptReplies = useMemo(() => {
        let filtered = promptRepliesRaw;

        // Apply filter
        if (filter === 'unread') {
            filtered = filtered.filter((r) => !r.isRead);
        } else if (filter === 'archived') {
            filtered = filtered.filter((r) => r.record.status === 'archived');
        } else {
            // "All" hides archived by default
            filtered = filtered.filter((r) => r.record.status !== 'archived');
        }

        // Apply search
        if (debouncedSearch) {
            const q = debouncedSearch.toLowerCase();
            filtered = filtered.filter(
                (r) =>
                    r.transcription?.toLowerCase().includes(q) ||
                    r.author?.displayName?.toLowerCase().includes(q),
            );
        }

        // Sort newest first
        return [...filtered].sort((a, b) => {
            const dateA = typeof a.record.createdAt === 'string' ? new Date(a.record.createdAt) : a.record.createdAt;
            const dateB = typeof b.record.createdAt === 'string' ? new Date(b.record.createdAt) : b.record.createdAt;
            return (dateB as Date).getTime() - (dateA as Date).getTime();
        });
    }, [promptRepliesRaw, filter, debouncedSearch]);

    const handlePlaybackComplete = useCallback(
        async (reply: ReplyView) => {
            if (!reply.isRead) {
                try {
                    await replyService.markAsRead(reply.record.id);
                } catch {
                    // Non-critical
                }
            }
        },
        [],
    );

    const handleStatusChange = useCallback(
        (replyId: string, status: string) => {
            replyStatus.mutate({ replyId, status: status as 'live' | 'archived' | 'deleted' });
        },
        [replyStatus],
    );

    const handleRecordingAccepted = async (uri: string) => {
        if (!id) return;
        setSubmitting(true);
        try {
            const audioUrl = await storageService.uploadAudio(uri);
            await replyService.createReply(id, audioUrl);
            Alert.alert('Sent', 'Your reply has been sent.');
            setShowRecorder(false);
            refetch();
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : 'Failed to send reply';
            Alert.alert('Error', message);
        } finally {
            setSubmitting(false);
        }
    };

    if (isLoading) {
        return (
            <View style={styles.container}>
                <SkeletonList count={5} type="reply" />
            </View>
        );
    }

    return (
        <View style={styles.container}>
            <Stack.Screen options={{
                title: 'Replies',
                headerRight: () => (
                    <TouchableOpacity onPress={handleShare} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                        <Share2 size={20} color={colors.foreground} />
                    </TouchableOpacity>
                ),
            }} />

            {/* Filter tabs */}
            <FilterTabs options={FILTER_OPTIONS} value={filter} onChange={setFilter} />

            {/* Search bar */}
            <View style={styles.searchContainer}>
                <SearchBar
                    value={searchText}
                    onChangeText={setSearchText}
                    placeholder="Search replies..."
                />
            </View>

            <FlatList
                data={promptReplies}
                keyExtractor={(item) => item.record.id}
                renderItem={({ item }) => (
                    <ReplyListItem
                        reply={item}
                        onStatusChange={handleStatusChange}
                        onPlaybackComplete={handlePlaybackComplete}
                        onPress={(r) => router.push(`/replies/${r.record.id}`)}
                        isSelected={bulk.selectedIds.has(item.record.id)}
                        multiSelectMode={bulk.multiSelectMode}
                        onToggleSelect={bulk.toggleSelect}
                        onLongPress={bulk.enterMultiSelect}
                        searchQuery={debouncedSearch || undefined}
                    />
                )}
                ListEmptyComponent={
                    error ? (
                        <View style={styles.errorContainer}>
                            <AlertCircle size={32} color={colors.destructive} />
                            <Text style={styles.errorText}>Failed to load replies. Pull to refresh.</Text>
                            <TouchableOpacity style={styles.retryButton} onPress={() => refetch()}>
                                <Text style={styles.retryText}>Retry</Text>
                            </TouchableOpacity>
                        </View>
                    ) : (
                        <EmptyState
                            icon={MessageSquare}
                            title="No replies yet"
                            description="Share your prompt to start receiving voice replies"
                        />
                    )
                }
                ListFooterComponent={<View style={{ height: bulk.multiSelectMode ? 100 : 80 }} />}
                refreshing={isLoading}
                onRefresh={() => refetch()}
            />

            {/* Bulk action bar */}
            {bulk.multiSelectMode && (
                <BulkActionBar
                    selectedCount={bulk.selectedCount}
                    onMarkRead={() => bulk.executeBulkAction('markRead')}
                    onArchive={() => bulk.executeBulkAction('archive')}
                    onDelete={() => bulk.executeBulkAction('delete')}
                    onCancel={bulk.deselectAll}
                    isLoading={bulk.isLoading}
                />
            )}

            {/* Record reply FAB — hidden during multi-select */}
            {!bulk.multiSelectMode && (
                <TouchableOpacity style={styles.replyFab} onPress={() => setShowRecorder(true)} activeOpacity={0.8}>
                    <Text style={styles.replyFabText}>Reply</Text>
                </TouchableOpacity>
            )}

            {/* Recording modal */}
            <Modal visible={showRecorder} animationType="slide" transparent>
                <View style={styles.modalOverlay}>
                    <View style={styles.modalContent}>
                        <Text style={styles.modalTitle}>Record a Reply</Text>

                        {submitting ? (
                            <View style={styles.submittingArea}>
                                <ActivityIndicator size="large" color={colors.primary} />
                                <Text style={styles.submittingText}>Sending...</Text>
                            </View>
                        ) : (
                            <RecordingFlow
                                onAccept={handleRecordingAccepted}
                                compact
                            />
                        )}

                        <TouchableOpacity onPress={() => setShowRecorder(false)} style={styles.cancelButton}>
                            <Text style={styles.cancelText}>Cancel</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            </Modal>
        </View>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    searchContainer: { paddingHorizontal: spacing.md, paddingBottom: spacing.sm },
    // Reply FAB
    replyFab: { position: 'absolute', bottom: 24, right: 20, backgroundColor: colors.primary, paddingHorizontal: 24, paddingVertical: 14, borderRadius: radius.full, elevation: 6, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.25, shadowRadius: 4 },
    replyFabText: { color: colors.white, fontSize: fonts.md, fontWeight: '600' },
    // Modal
    modalOverlay: { flex: 1, backgroundColor: colors.scrim, justifyContent: 'flex-end' },
    modalContent: { backgroundColor: colors.background, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, padding: 24, paddingBottom: 40 },
    modalTitle: { fontSize: fonts.xl, fontWeight: 'bold', marginBottom: 20, textAlign: 'center', color: colors.foreground },
    submittingArea: { alignItems: 'center', paddingVertical: 24 },
    submittingText: { marginTop: 12, fontSize: fonts.sm, color: colors.mutedForeground },
    cancelButton: { marginTop: 16, alignItems: 'center', padding: 12 },
    cancelText: { color: colors.mutedForeground, fontSize: fonts.md },
    errorContainer: { alignItems: 'center', paddingVertical: 60, paddingHorizontal: spacing.lg },
    errorText: { fontSize: fonts.sm, color: colors.mutedForeground, textAlign: 'center', marginTop: 12, marginBottom: 16 },
    retryButton: { paddingHorizontal: 20, paddingVertical: 10, borderRadius: radius.md, borderWidth: 1, borderColor: colors.primary },
    retryText: { color: colors.primary, fontSize: fonts.sm, fontWeight: '600' },
});
