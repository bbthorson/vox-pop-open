import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Share as RNShare } from 'react-native';
import { useLocalSearchParams, Stack } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useCallback } from 'react';
import { FileText, Share2 } from 'lucide-react-native';
import type { ReplyView } from '@vox-pop/shared';
import AudioPlayer from '../../src/components/AudioPlayer';
import { getAudioProxyUrl } from '../../src/lib/api-client';
import InsightBadge from '../../src/components/InsightBadge';
import { NotesField } from '../../src/components/NotesField';
import EmptyState from '../../src/components/EmptyState';
import { replyService } from '../../src/services/replies';
import { colors, radius, fonts, spacing } from '../../src/theme';
import { getEngagementScoreColor } from '../../src/lib/engagement';

export default function ReplyDetailScreen() {
    const { id } = useLocalSearchParams<{ id: string }>();
    const queryClient = useQueryClient();

    // Find reply from cached inbox data
    const reply = useMemo(() => {
        const inbox = queryClient.getQueryData<ReplyView[]>(['inbox']);
        return inbox?.find((r) => r.record.id === id) ?? null;
    }, [id, queryClient]);

    const handleSaveNotes = useCallback(async (notes: string) => {
        if (!id) return;
        await replyService.updateNotes(id, notes);
    }, [id]);

    const handleShareAudio = useCallback(async () => {
        if (!reply?.record.audioUrl) return;
        // Single source of truth for the proxy URL — was previously
        // hand-built here with `${APP_CONFIG.BASE_URL}/api/v1/audio?...`.
        // Centralized in `getAudioProxyUrl` as part of the Phase 2 wrap.
        const proxyUrl = getAudioProxyUrl(reply.enhancedAudioUrl || reply.record.audioUrl);
        try {
            await RNShare.share({ url: proxyUrl, message: proxyUrl });
        } catch {
            // User cancelled
        }
    }, [reply]);

    const formatDate = (date: unknown) => {
        if (typeof date === 'string') return new Date(date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        if (date instanceof Date) return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        return '';
    };

    if (!reply) {
        return (
            <View style={styles.center}>
                <Stack.Screen options={{ title: 'Reply' }} />
                <EmptyState
                    icon={FileText}
                    title="Reply not found"
                    description="This reply may have been deleted or isn't cached yet"
                />
            </View>
        );
    }

    const aiComplete = reply.aiStatus === 'complete';
    const sentimentVariant = reply.sentiment === 'Positive' ? 'positive' : reply.sentiment === 'Negative' ? 'negative' : 'neutral';

    return (
        <ScrollView style={styles.container}>
            <Stack.Screen options={{ title: reply.author?.displayName || 'Reply' }} />

            {/* Author header */}
            <View style={styles.header}>
                <View style={styles.avatarPlaceholder}>
                    <Text style={styles.avatarText}>
                        {(reply.author?.displayName || '?').charAt(0).toUpperCase()}
                    </Text>
                </View>
                <View style={styles.headerInfo}>
                    <Text style={styles.authorName}>{reply.author?.displayName || 'Unknown'}</Text>
                    {reply.author?.handle && (
                        <Text style={styles.handle}>@{reply.author.handle}</Text>
                    )}
                    <Text style={styles.date}>{formatDate(reply.record.createdAt)}</Text>
                </View>
            </View>

            {/* Audio player */}
            {reply.record.audioUrl && (
                <View style={styles.section}>
                    <AudioPlayer
                        uri={getAudioProxyUrl(reply.enhancedAudioUrl || reply.record.audioUrl)}
                        duration={reply.duration ? reply.duration * 1000 : undefined}
                        peaks={reply.record.waveformPeaks}
                    />
                    <View style={styles.audioActions}>
                        {reply.enhancedAudioUrl && (
                            <Text style={styles.enhancedLabel}>Enhanced audio</Text>
                        )}
                        <TouchableOpacity onPress={handleShareAudio} style={styles.shareButton}>
                            <Share2 size={14} color={colors.mutedForeground} />
                            <Text style={styles.shareButtonText}>Share audio</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            )}

            {/* Transcription */}
            <View style={styles.section}>
                <Text style={styles.sectionTitle}>Transcription</Text>
                {reply.transcription ? (
                    <Text style={styles.transcriptionText}>{reply.transcription}</Text>
                ) : (
                    <Text style={styles.placeholder}>
                        {reply.aiStatus === 'pending' ? 'Transcription in progress...' : 'No transcription available'}
                    </Text>
                )}
            </View>

            {/* AI Insights */}
            {aiComplete && (reply.sentiment || reply.energyLevel || reply.engagementScore != null) && (
                <View style={styles.section}>
                    <Text style={styles.sectionTitle}>Insights</Text>
                    <View style={styles.badgeRow}>
                        {reply.sentiment && (
                            <InsightBadge label={`${reply.sentiment}`} variant={sentimentVariant} />
                        )}
                        {reply.energyLevel && (
                            <InsightBadge
                                label={`${reply.energyLevel} Energy`}
                                variant={reply.energyLevel === 'High' ? 'positive' : 'neutral'}
                            />
                        )}
                        {reply.engagementScore != null && (
                            <InsightBadge
                                label={`Score: ${reply.engagementScore}/10`}
                                variant={reply.engagementScore >= 7 ? 'positive' : reply.engagementScore <= 3 ? 'negative' : 'default'}
                            />
                        )}
                    </View>
                </View>
            )}

            {/* AI Labels / Tags */}
            {reply.aiLabels && reply.aiLabels.length > 0 && (
                <View style={styles.section}>
                    <Text style={styles.sectionTitle}>Tags</Text>
                    <View style={styles.badgeRow}>
                        {reply.aiLabels.map((label) => (
                            <InsightBadge key={label} label={label} variant="neutral" />
                        ))}
                    </View>
                </View>
            )}

            {/* AI Summary */}
            {reply.aiSummary && (
                <View style={styles.section}>
                    <Text style={styles.sectionTitle}>Summary</Text>
                    <Text style={styles.summaryText}>{reply.aiSummary}</Text>
                </View>
            )}

            {/* Notes */}
            <View style={styles.section}>
                <Text style={styles.sectionTitle}>Notes</Text>
                <NotesField
                    value={reply.notes || ''}
                    onSave={handleSaveNotes}
                    placeholder="Add private notes about this reply..."
                />
            </View>

            <View style={{ height: 40 }} />
        </ScrollView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
    header: {
        flexDirection: 'row',
        padding: spacing.lg,
        borderBottomWidth: 1,
        borderBottomColor: colors.borderLight,
        alignItems: 'center',
    },
    avatarPlaceholder: {
        width: 56,
        height: 56,
        borderRadius: 28,
        backgroundColor: colors.secondary,
        justifyContent: 'center',
        alignItems: 'center',
    },
    avatarText: { fontSize: fonts.xl, fontWeight: 'bold', color: colors.mutedForeground },
    headerInfo: { marginLeft: spacing.md, flex: 1 },
    authorName: { fontSize: fonts.lg, fontWeight: '700', color: colors.foreground },
    handle: { fontSize: fonts.sm, color: colors.mutedForeground, marginTop: 2 },
    date: { fontSize: fonts.xs, color: colors.mutedForeground, marginTop: 4 },
    section: {
        padding: spacing.md,
        borderBottomWidth: 1,
        borderBottomColor: colors.borderLight,
    },
    sectionTitle: {
        fontSize: fonts.xs,
        fontWeight: '600',
        color: colors.mutedForeground,
        textTransform: 'uppercase',
        letterSpacing: 0.5,
        marginBottom: spacing.sm,
    },
    transcriptionText: {
        fontSize: fonts.md,
        color: colors.foreground,
        lineHeight: 24,
    },
    placeholder: {
        fontSize: fonts.sm,
        color: colors.mutedForeground,
        fontStyle: 'italic',
    },
    audioActions: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginTop: 4,
    },
    enhancedLabel: {
        fontSize: fonts.xs,
        color: colors.primary,
        fontWeight: '500',
    },
    shareButton: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
    },
    shareButtonText: {
        fontSize: fonts.xs,
        color: colors.mutedForeground,
    },
    badgeRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8,
    },
    summaryText: {
        fontSize: fonts.sm,
        color: colors.foreground,
        lineHeight: 22,
    },
});
