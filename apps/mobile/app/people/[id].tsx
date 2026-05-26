import { View, Text, StyleSheet, Image, ActivityIndicator, SectionList, TouchableOpacity } from 'react-native';
import { useLocalSearchParams, Stack } from 'expo-router';
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { User, Mic, AlertCircle, MessageSquare } from 'lucide-react-native';
import { peopleService } from '../../src/services/people';
import { NotesField } from '../../src/components/NotesField';
import AudioPlayer from '../../src/components/AudioPlayer';
import { getAudioProxyUrl } from '../../src/lib/api-client';
import EmptyState from '../../src/components/EmptyState';
import type { ReplyView } from '@vox-pop/shared';
import { colors, radius, fonts, spacing } from '../../src/theme';

export default function PersonDetailScreen() {
    const { id: handle } = useLocalSearchParams<{ id: string }>();

    // Fetch person's replies
    const { data: replies = [], isLoading: repliesLoading } = useQuery({
        queryKey: ['person-replies', handle],
        queryFn: () => peopleService.getPersonReplies(handle!),
        enabled: !!handle,
    });

    // Fetch notes
    const { data: notesData } = useQuery({
        queryKey: ['person-notes', handle],
        queryFn: () => peopleService.getPersonNotes(handle!),
        enabled: !!handle,
    });

    const toTimestamp = (d: unknown): number => {
        if (d instanceof Date) return d.getTime();
        if (typeof d === 'string') return new Date(d).getTime();
        return 0;
    };

    // Group replies by prompt
    const sections = useMemo(() => {
        const grouped = new Map<string, { title: string; data: ReplyView[] }>();
        for (const reply of replies) {
            const promptId = reply.record.promptId;
            if (!grouped.has(promptId)) {
                grouped.set(promptId, { title: `Prompt`, data: [] });
            }
            grouped.get(promptId)!.data.push(reply);
        }
        // Sort sections by most recent reply
        return Array.from(grouped.values()).sort((a, b) => {
            return toTimestamp(b.data[0].record.createdAt) - toTimestamp(a.data[0].record.createdAt);
        });
    }, [replies]);

    const handleSaveNotes = async (notes: string) => {
        if (!handle) return;
        await peopleService.updatePersonNotes(handle, notes, notesData?.tags || []);
    };

    const formatDate = (date: unknown) => {
        if (typeof date === 'string') return new Date(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        if (date instanceof Date) return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        return '';
    };

    // Stats derived from replies
    const stats = useMemo(() => {
        if (replies.length === 0) return null;
        const dates = replies.map((r) => toTimestamp(r.record.createdAt));
        return {
            totalReplies: replies.length,
            firstContact: new Date(Math.min(...dates)),
            lastActive: new Date(Math.max(...dates)),
        };
    }, [replies]);

    if (repliesLoading) {
        return (
            <View style={styles.center}>
                <ActivityIndicator size="large" color={colors.primary} />
            </View>
        );
    }

    return (
        <SectionList
            style={styles.container}
            sections={sections}
            keyExtractor={(item) => item.record.id}
            stickySectionHeadersEnabled={false}
            ListHeaderComponent={
                <View>
                    <Stack.Screen options={{ title: handle ? `@${handle}` : 'Contact' }} />

                    {/* Contact header */}
                    <View style={styles.header}>
                        <View style={[styles.avatar, styles.avatarPlaceholder]}>
                            <Text style={styles.avatarText}>
                                {(handle || '?').charAt(0).toUpperCase()}
                            </Text>
                        </View>
                        <Text style={styles.name}>@{handle}</Text>

                        {stats && (
                            <View style={styles.statsRow}>
                                <View style={styles.stat}>
                                    <Text style={styles.statValue}>{stats.totalReplies}</Text>
                                    <Text style={styles.statLabel}>Replies</Text>
                                </View>
                                <View style={styles.stat}>
                                    <Text style={styles.statValue}>{formatDate(stats.firstContact)}</Text>
                                    <Text style={styles.statLabel}>First Contact</Text>
                                </View>
                                <View style={styles.stat}>
                                    <Text style={styles.statValue}>{formatDate(stats.lastActive)}</Text>
                                    <Text style={styles.statLabel}>Last Active</Text>
                                </View>
                            </View>
                        )}
                    </View>

                    {/* Notes section */}
                    <View style={styles.notesSection}>
                        <Text style={styles.sectionTitle}>Notes</Text>
                        <NotesField
                            value={notesData?.notes || ''}
                            onSave={handleSaveNotes}
                            placeholder="Add private notes about this contact..."
                        />
                    </View>

                    {/* Activity header */}
                    {sections.length > 0 && (
                        <Text style={[styles.sectionTitle, { paddingHorizontal: spacing.md, paddingTop: spacing.md }]}>
                            Activity
                        </Text>
                    )}
                </View>
            }
            renderSectionHeader={({ section }) => (
                <View style={styles.promptHeader}>
                    <Mic size={14} color={colors.primary} />
                    <Text style={styles.promptTitle} numberOfLines={1}>{section.title}</Text>
                </View>
            )}
            renderItem={({ item }) => (
                <View style={styles.replyItem}>
                    <Text style={styles.replyDate}>{formatDate(item.record.createdAt)}</Text>
                    {item.transcription && (
                        <Text style={styles.transcription} numberOfLines={3}>{item.transcription}</Text>
                    )}
                    {item.record.audioUrl && (
                        <AudioPlayer
                            uri={getAudioProxyUrl(item.enhancedAudioUrl || item.record.audioUrl)}
                            duration={item.duration ? item.duration * 1000 : undefined}
                            peaks={item.record.waveformPeaks}
                        />
                    )}
                </View>
            )}
            ListEmptyComponent={
                <EmptyState
                    icon={MessageSquare}
                    title="No activity yet"
                    description="Replies from this contact will appear here"
                />
            }
            ListFooterComponent={<View style={{ height: 40 }} />}
        />
    );
}

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
    header: {
        padding: spacing.lg,
        alignItems: 'center',
        borderBottomWidth: 1,
        borderBottomColor: colors.borderLight,
    },
    avatar: { width: 72, height: 72, borderRadius: 36, marginBottom: 10 },
    avatarPlaceholder: { backgroundColor: colors.secondary, justifyContent: 'center', alignItems: 'center' },
    avatarText: { fontSize: fonts['2xl'], fontWeight: 'bold', color: colors.mutedForeground },
    name: { fontSize: fonts.lg, fontWeight: '700', color: colors.foreground },
    statsRow: { flexDirection: 'row', gap: 24, marginTop: spacing.md },
    stat: { alignItems: 'center' },
    statValue: { fontSize: fonts.md, fontWeight: '600', color: colors.foreground },
    statLabel: { fontSize: fonts.xs, color: colors.mutedForeground, marginTop: 2 },
    notesSection: { padding: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.borderLight },
    sectionTitle: { fontSize: fonts.sm, fontWeight: '600', color: colors.foreground, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: spacing.xs },
    promptHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: spacing.md,
        paddingVertical: 10,
        backgroundColor: colors.secondary,
        borderBottomWidth: 1,
        borderBottomColor: colors.borderLight,
    },
    promptTitle: { fontSize: fonts.sm, fontWeight: '600', color: colors.foreground, flex: 1 },
    replyItem: { paddingHorizontal: spacing.md, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.borderLight },
    replyDate: { fontSize: fonts.xs, color: colors.mutedForeground, marginBottom: 4 },
    transcription: { fontSize: fonts.sm, color: colors.foreground, lineHeight: 20, marginBottom: 6 },
});
