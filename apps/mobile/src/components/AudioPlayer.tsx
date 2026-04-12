import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Play, Pause } from 'lucide-react-native';
import { useAudioPlayback } from '../hooks/useAudioPlayback';
import { formatDuration } from '../lib/format';
import PlaybackWaveform from './PlaybackWaveform';
import { colors, fonts } from '../theme';

interface AudioPlayerProps {
    uri: string;
    duration?: number;
    peaks?: number[];
    onPlaybackComplete?: () => void;
}

export default function AudioPlayer({ uri, duration: initialDuration, peaks, onPlaybackComplete }: AudioPlayerProps) {
    const { isPlaying, positionMs, durationMs, togglePlayback, seekTo, progress } = useAudioPlayback(uri, {
        onPlaybackComplete,
    });

    const displayDuration = durationMs || initialDuration || 0;
    const displayProgress = displayDuration > 0 ? positionMs / displayDuration : progress;

    const handleSeek = (seekProgress: number) => {
        if (displayDuration > 0) {
            seekTo(Math.floor(seekProgress * displayDuration));
        }
    };

    return (
        <View style={styles.container}>
            <TouchableOpacity onPress={togglePlayback} style={styles.playButton}>
                {isPlaying ? (
                    <Pause size={18} color={colors.white} fill={colors.white} />
                ) : (
                    <Play size={18} color={colors.white} fill={colors.white} />
                )}
            </TouchableOpacity>
            <View style={styles.progressArea}>
                {peaks?.length ? (
                    <PlaybackWaveform
                        peaks={peaks}
                        progress={displayProgress}
                        height={32}
                        onSeek={handleSeek}
                    />
                ) : (
                    <View style={styles.progressTrack}>
                        <View style={[styles.progressFill, { width: `${displayProgress * 100}%` }]} />
                    </View>
                )}
                <Text style={styles.time}>
                    {formatDuration(positionMs)} / {formatDuration(displayDuration)}
                </Text>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    container: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8 },
    playButton: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.primary, justifyContent: 'center', alignItems: 'center', marginRight: 12 },
    progressArea: { flex: 1 },
    progressTrack: { height: 4, backgroundColor: colors.border, borderRadius: 2, overflow: 'hidden' },
    progressFill: { height: '100%', backgroundColor: colors.primary, borderRadius: 2 },
    time: { fontSize: fonts.xs, color: colors.mutedForeground, marginTop: 4 },
});
