import { formatRelative } from '@vox-pop/ui/lib/utils/format-relative';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { AudioPlayer } from '@/components/AudioPlayer';
import { Avatar } from '@/components/Avatar';
import { Separator } from '@/components/Separator';
import { useMarkRead, useReply } from '@/hooks/use-inbox';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { ScrollView, Text, View } from '@/tw';

/**
 * Voicemail detail — playback, transcript, AI summary (spec § 2).
 *
 * Reads from the `inbox_cache` the feed already populated rather than
 * re-fetching a single reply: the feed carries every field this screen renders,
 * so a network round-trip here would only add latency and a spinner to data
 * already in hand. Opening offline therefore works for anything ever listed.
 *
 * Opening a voicemail marks it read, mirroring the dashboard's behaviour on
 * selecting a reply.
 */
export default function ReplyDetail() {
    const { id } = useLocalSearchParams<{ id: string }>();
    const { data: reply } = useReply(id ?? '');
    const markRead = useMarkRead();
    const colors = useThemeColors();

    /**
     * The root `Stack` sets `headerShown: false` and this route lives OUTSIDE
     * `(tabs)`, so without re-enabling the header here the screen renders with
     * no title and no back affordance — recoverable only via the Android
     * hardware back button. The tab layout can't cover this; it only styles its
     * own children. Colors come from the palette for the same reason they do
     * there: react-navigation takes color strings, not classNames.
     */
    const headerOptions = {
        headerShown: true,
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.foreground,
    } as const;

    // Fire once per newly-opened unread voicemail. `markRead.mutate` is stable,
    // and the `is_unread` guard stops the post-invalidation re-render from
    // queueing a second call.
    useEffect(() => {
        if (reply?.is_unread) {
            markRead.mutate(reply.id);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [reply?.id, reply?.is_unread]);

    if (!reply) {
        return (
            <View className="flex-1 bg-background">
                <Stack.Screen options={{ ...headerOptions, title: 'Voicemail' }} />
                <Text className="p-8 text-center text-muted-foreground">
                    This voicemail isn&apos;t available offline. Pull to refresh the inbox and try again.
                </Text>
            </View>
        );
    }

    const label = reply.caller_label || reply.caller_uid || 'Unknown caller';
    const when = formatRelative(reply.created_at);

    return (
        <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-6 p-6">
            <Stack.Screen options={{ ...headerOptions, title: label }} />

            <View className="items-center gap-3">
                <Avatar name={label} size={72} />
                <View className="items-center gap-1">
                    <Text className="text-xl font-semibold text-foreground">{label}</Text>
                    {when != null ? (
                        <Text className="text-sm text-muted-foreground">{when}</Text>
                    ) : null}
                </View>
            </View>

            {reply.audio_url ? (
                <AudioPlayer url={reply.audio_url} durationMs={reply.duration_ms} testID="reply-audio" />
            ) : (
                // Enrichment can complete before the audio embed is hydrated, so
                // this is a real intermediate state, not just an error case.
                <Text className="text-center text-sm text-muted-foreground">
                    No audio attached to this message.
                </Text>
            )}

            {reply.summary ? (
                <>
                    <Separator />
                    <View className="gap-2">
                        <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Summary
                        </Text>
                        <Text className="text-base leading-6 text-foreground">{reply.summary}</Text>
                    </View>
                </>
            ) : null}

            {reply.transcript ? (
                <>
                    <Separator />
                    <View className="gap-2">
                        <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Transcript
                        </Text>
                        <Text className="text-base leading-6 text-foreground">{reply.transcript}</Text>
                    </View>
                </>
            ) : null}

            {!reply.summary && !reply.transcript ? (
                <Text className="text-center text-sm text-muted-foreground">
                    Transcription is still processing.
                </Text>
            ) : null}
        </ScrollView>
    );
}
