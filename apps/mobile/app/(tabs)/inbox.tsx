import { useMemo } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import type { InboxRow } from '@/db';
import { formatDuration } from '@/lib/format';
import * as inbox from '@/services/inbox';
import { colors, fonts, radius, spacing } from '@/theme';

/**
 * Inbox tab — voicemail (spec § 2, § 10).
 *
 * Each row is an Antiphony reply post captured by the shipped call pipeline:
 * the owner's live prompt greeted the caller, and their message landed here.
 * Served from the local cache for instant/offline open; the sync engine
 * refreshes it from the BFF.
 *
 * TODO(phase-1): recover the audio playback keepers from git history
 * (AudioPlayer, PlaybackWaveform, useAudioPlayback) and wire tap → play +
 * mark-read; transcript/summary display; caller-name resolution against the
 * local contacts table.
 */
export default function InboxScreen() {
    const rows = useMemo<InboxRow[]>(() => inbox.listCached(), []);

    return (
        <View style={styles.screen}>
            <FlatList
                data={rows}
                keyExtractor={(r) => r.id}
                ItemSeparatorComponent={() => <View style={styles.sep} />}
                ListEmptyComponent={
                    <Text style={styles.empty}>
                        No voicemails yet. Missed calls that divert to Vox Pop show up here.
                    </Text>
                }
                renderItem={({ item }) => (
                    <View style={styles.row}>
                        <View style={[styles.dot, item.is_unread ? styles.dotUnread : null]} />
                        <View style={styles.rowBody}>
                            <Text style={styles.caller}>{item.caller_label || item.caller_uid || 'Unknown caller'}</Text>
                            <Text style={styles.preview} numberOfLines={2}>
                                {item.summary || item.transcript || 'Voicemail'}
                            </Text>
                        </View>
                        {item.duration_ms != null ? (
                            <Text style={styles.duration}>{formatDuration(item.duration_ms)}</Text>
                        ) : null}
                    </View>
                )}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.background },
    row: { flexDirection: 'row', alignItems: 'center', padding: spacing.md, gap: spacing.md },
    rowBody: { flex: 1 },
    dot: { width: 8, height: 8, borderRadius: radius.full, backgroundColor: 'transparent' },
    dotUnread: { backgroundColor: colors.primary },
    caller: { fontSize: fonts.md, fontWeight: '600', color: colors.foreground },
    preview: { fontSize: fonts.sm, color: colors.mutedForeground, marginTop: 2 },
    duration: { fontSize: fonts.sm, color: colors.mutedForeground },
    sep: { height: 1, backgroundColor: colors.borderLight, marginLeft: spacing.md },
    empty: { padding: spacing.xl, textAlign: 'center', color: colors.mutedForeground, fontSize: fonts.md },
});
