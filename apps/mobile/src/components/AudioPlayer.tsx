import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { Pause, Play } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import type { LayoutChangeEvent } from 'react-native';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { formatDuration } from '@/lib/format';
import { Pressable, Text, View } from '@/tw';

export interface AudioPlayerProps {
    /** The reply's audio embed URL — already a signed, directly playable URL. */
    url: string;
    /**
     * Duration from the embed metadata, in ms. Used for the elapsed/total
     * readout until the player reports its own — `AudioStatus.duration` is 0
     * until the media loads, which would otherwise flash "0:00" on open.
     */
    durationMs?: number | null;
    /**
     * Fired when the user starts playback (not on resume-after-seek, and not
     * when the player merely loads). The screen uses it as the signal that a
     * voicemail is actually being listened to — see `PushPrimer`.
     */
    onPlay?: () => void;
    testID?: string;
}

/**
 * Voicemail playback.
 *
 * **The embed URL is played as-is.** Antiphony's hydration already returns a
 * short-lived SIGNED Storage URL in `embed.url`, so it is directly playable.
 * There is no BFF audio proxy to route it through: `GET /api/v1/audio` was a
 * core-api endpoint, and core-api was deleted in Stream 4 E2 — the BFF only
 * serves `/api/v1/audio/upload*`. apps/web and apps/embed both play the wire
 * URL directly for the same reason.
 *
 * The consequence of the signed URL is a TTL, not a proxy: a screen left open
 * long enough will fail to start playback on a stale URL. Refetching the reply
 * is the fix if that ever shows up in practice.
 *
 * Seeking is tap-to-position on the track rather than a draggable thumb. A real
 * thumb needs a gesture handler and a shared value to stay smooth, which is
 * more machinery than a voicemail needs; tap-to-seek covers "replay that bit"
 * with a fraction of the surface.
 */
export function AudioPlayer({ url, durationMs, onPlay, testID }: AudioPlayerProps) {
    const colors = useThemeColors();
    const source = useMemo(() => ({ uri: url }), [url]);
    const player = useAudioPlayer(source);
    const status = useAudioPlayerStatus(player);
    const [trackWidth, setTrackWidth] = useState(0);

    // The player reports 0 until the media loads; fall back to the embed's
    // metadata so the total time is right from the first frame.
    const totalSeconds = status.duration > 0 ? status.duration : (durationMs ?? 0) / 1000;
    const elapsedSeconds = status.currentTime;
    const progress = totalSeconds > 0 ? Math.min(elapsedSeconds / totalSeconds, 1) : 0;

    const toggle = useCallback(() => {
        if (status.playing) {
            player.pause();
            return;
        }
        // Restarting from the end is the expected affordance — otherwise a
        // finished message leaves the button dead until it's manually seeked.
        if (status.didJustFinish || (totalSeconds > 0 && elapsedSeconds >= totalSeconds - 0.05)) {
            void player.seekTo(0);
        }
        player.play();
        onPlay?.();
    }, [player, status.playing, status.didJustFinish, elapsedSeconds, totalSeconds, onPlay]);

    const onTrackLayout = useCallback((e: LayoutChangeEvent) => {
        setTrackWidth(e.nativeEvent.layout.width);
    }, []);

    const onTrackPress = useCallback(
        (locationX: number) => {
            if (trackWidth <= 0 || totalSeconds <= 0) return;
            const ratio = Math.max(0, Math.min(locationX / trackWidth, 1));
            void player.seekTo(ratio * totalSeconds);
        },
        [player, trackWidth, totalSeconds],
    );

    const isBusy = status.isBuffering || !status.isLoaded;

    return (
        <View className="gap-3" testID={testID}>
            <View className="flex-row items-center gap-4">
                <Pressable
                    onPress={toggle}
                    disabled={isBusy && !status.playing}
                    accessibilityRole="button"
                    accessibilityLabel={status.playing ? 'Pause' : 'Play'}
                    accessibilityState={{ disabled: isBusy && !status.playing }}
                    className={`h-14 w-14 items-center justify-center rounded-full ${
                        isBusy && !status.playing ? 'bg-muted' : 'bg-primary'
                    }`}
                    testID={testID ? `${testID}-toggle` : undefined}
                >
                    {status.playing ? (
                        <Pause size={24} color={colors.primaryForeground} fill={colors.primaryForeground} />
                    ) : (
                        <Play size={24} color={colors.primaryForeground} fill={colors.primaryForeground} />
                    )}
                </Pressable>

                <View className="flex-1 gap-2">
                    <Pressable
                        onLayout={onTrackLayout}
                        onPress={(e) => onTrackPress(e.nativeEvent.locationX)}
                        accessibilityRole="adjustable"
                        accessibilityLabel="Playback position"
                        // A 16pt hit slop on a 6pt bar — the visual track stays
                        // thin without making the seek target unusable.
                        hitSlop={{ top: 16, bottom: 16 }}
                        className="justify-center py-2"
                    >
                        <View className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                            <View
                                className="h-full rounded-full bg-primary"
                                style={{ width: `${progress * 100}%` }}
                            />
                        </View>
                    </Pressable>

                    <View className="flex-row justify-between">
                        <Text className="text-xs tabular-nums text-muted-foreground">
                            {formatDuration(elapsedSeconds * 1000)}
                        </Text>
                        <Text className="text-xs tabular-nums text-muted-foreground">
                            {formatDuration(totalSeconds * 1000)}
                        </Text>
                    </View>
                </View>
            </View>
        </View>
    );
}
