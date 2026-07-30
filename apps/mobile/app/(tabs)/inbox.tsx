import { useMemo } from 'react';
import { FlatList } from 'react-native';
import type { InboxRow } from '@/db';
import { formatDuration } from '@/lib/format';
import * as inbox from '@/services/inbox';
import { Text, View } from '@/tw';

/**
 * Inbox tab — voicemail (spec § 2, § 10).
 *
 * Each row is an Antiphony reply post captured by the shipped call pipeline:
 * the owner's live prompt greeted the caller, and their message landed here.
 * Served from the local cache for instant/offline open; the sync engine
 * refreshes it from the BFF.
 *
 * TODO(phase-3): this tab becomes Replies, sourced from the BFF reply feed via
 * React Query, with tap → detail route, playback, and mark-read; caller-name
 * resolution moves onto the people service.
 */
export default function InboxScreen() {
    const rows = useMemo<InboxRow[]>(() => inbox.listCached(), []);

    return (
        <View className="flex-1 bg-background">
            <FlatList
                data={rows}
                keyExtractor={(r) => r.id}
                ItemSeparatorComponent={() => <View className="ml-4 h-px bg-border" />}
                ListEmptyComponent={
                    <Text className="p-8 text-center text-base text-muted-foreground">
                        No voicemails yet. Missed calls that divert to Vox Pop show up here.
                    </Text>
                }
                renderItem={({ item }) => (
                    <View className="flex-row items-center gap-4 p-4">
                        <View
                            className={`h-2 w-2 rounded-full ${
                                item.is_unread ? 'bg-primary' : 'bg-transparent'
                            }`}
                        />
                        <View className="flex-1">
                            <Text className="text-base font-semibold text-foreground">
                                {item.caller_label || item.caller_uid || 'Unknown caller'}
                            </Text>
                            <Text className="mt-0.5 text-sm text-muted-foreground" numberOfLines={2}>
                                {item.summary || item.transcript || 'Voicemail'}
                            </Text>
                        </View>
                        {item.duration_ms != null ? (
                            <Text className="text-sm text-muted-foreground">
                                {formatDuration(item.duration_ms)}
                            </Text>
                        ) : null}
                    </View>
                )}
            />
        </View>
    );
}
