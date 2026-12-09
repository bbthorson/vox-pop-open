import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { Pause, Play } from 'lucide-react-native';
import { useCallback, useEffect, useMemo } from 'react';
import { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import Svg, { Circle, Path } from 'react-native-svg';
import { useThemeColors } from '@/hooks/use-theme-colors';
import {
    DOT_PANEL_SIZE,
    clampProgress,
    playGlyphOffset,
    playbackIconSize,
    progressWedgePath,
    ringStrokeMetrics,
} from '@/lib/dot-geometry';
import { Pressable, View } from '@/tw';
import { AnimatedView } from '@/tw/animated';

export interface AudioDotProps {
    /** The reply or prompt audio URL — already a signed, directly playable URL. */
    url: string;
    /**
     * Duration from the embed metadata, in ms. Used until `expo-audio` finishes
     * loading metadata so progress math stays well-defined from the first frame.
     */
    durationMs?: number | null;
    /**
     * Fired when the user starts playback (not on pause, and not on mere load).
     * The reply screen uses it to arm `PushPrimer`.
     */
    onPlay?: () => void;
    /**
     * Optional diameter in pt. Defaults to `DOT_PANEL_SIZE` (160pt), matching
     * web's `DOT_SIZE.panel`.
     */
    size?: number;
    /**
     * Accessible subject noun ("Play reply", "Play prompt", etc.). Defaults to
     * bare "Play" / "Pause".
     */
    subject?: string;
    testID?: string;
}

const RING_STROKE_WIDTH = 3;
const SWEEP_INSET = 8;

/**
 * Mobile Dot audio player — native counterpart of web's `AudioDot` + `ListenDot`
 * (`packages/brand-ui`), rebuilt on `expo-audio` + `react-native-svg` +
 * `react-native-reanimated`.
 *
 * Visual language matches web's filled primary dot:
 * - Centered circular `DotMark` container (`size` × `size`)
 * - Clockwise SVG progress sweep fill + hairline progress ring from 12 o'clock
 * - Centered primary Play/Pause glyph sized proportionally via `dot-geometry.ts`
 *
 * Progress math and `seekTo` are structured so a future rotary scrub gesture
 * (`angleToProgress` in `dot-geometry.ts`) can attach without rewriting the Dot.
 */
export function AudioDot({
    url,
    durationMs,
    onPlay,
    size = DOT_PANEL_SIZE,
    subject,
    testID,
}: AudioDotProps) {
    const colors = useThemeColors();
    const source = useMemo(() => ({ uri: url }), [url]);
    const player = useAudioPlayer(source);
    const status = useAudioPlayerStatus(player);

    const totalSeconds = status.duration > 0 ? status.duration : (durationMs ?? 0) / 1000;
    const elapsedSeconds = status.currentTime;
    const progress = totalSeconds > 0 ? clampProgress(elapsedSeconds / totalSeconds) : 0;

    // Subtle press scale on the UI thread via Reanimated.
    const scale = useSharedValue(1);
    const animatedStyle = useAnimatedStyle(() => ({
        transform: [{ scale: scale.value }],
    }));

    // Reset press scale if the component leaves playing/busy unexpectedly.
    useEffect(() => {
        if (!status.playing) {
            scale.set(withTiming(1, { duration: 150 }));
        }
    }, [status.playing, scale]);

    const toggle = useCallback(() => {
        if (status.playing) {
            player.pause();
            return;
        }
        // Restart from the beginning when replaying a finished clip.
        if (status.didJustFinish || (totalSeconds > 0 && elapsedSeconds >= totalSeconds - 0.05)) {
            void player.seekTo(0);
        }
        // On iOS, expo-audio defaults playsInSilentMode to false (ambient),
        // which is silenced by the hardware ringer switch.
        void setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
        player.play();
        onPlay?.();
    }, [player, status.playing, status.didJustFinish, elapsedSeconds, totalSeconds, onPlay]);

    const handlePressIn = useCallback(() => {
        scale.set(withTiming(0.96, { duration: 90 }));
    }, [scale]);

    const handlePressOut = useCallback(() => {
        scale.set(withTiming(1, { duration: 140 }));
    }, [scale]);

    const isBusy = Boolean(status.isBuffering) || !status.isLoaded;
    const disabled = isBusy && !status.playing;
    const iconSize = playbackIconSize(size);
    const center = size / 2;
    const ringRadius = center - RING_STROKE_WIDTH / 2 - 2;
    const sweepRadius = Math.max(0, center - SWEEP_INSET);
    const wedgePath = progressWedgePath(center, center, sweepRadius, progress);
    const { circumference, dashOffset } = ringStrokeMetrics(ringRadius, progress);

    const playLabel = subject ? `Play ${subject}` : 'Play';
    const pauseLabel = subject ? `Pause ${subject}` : 'Pause';

    return (
        <View className="items-center justify-center py-2" testID={testID}>
            <AnimatedView style={animatedStyle}>
                <Pressable
                    onPress={toggle}
                    onPressIn={handlePressIn}
                    onPressOut={handlePressOut}
                    disabled={disabled}
                    accessibilityRole="button"
                    accessibilityLabel={status.playing ? pauseLabel : playLabel}
                    accessibilityState={{ disabled }}
                    className={`items-center justify-center overflow-hidden rounded-full border border-primary/20 bg-card shadow-sm ${
                        disabled ? 'opacity-60' : ''
                    }`}
                    style={{ width: size, height: size }}
                    testID={testID ? `${testID}-toggle` : undefined}
                >
                    {/* Progress sweep + ring layer (SVG, clockwise from 12 o'clock) */}
                    <View
                        pointerEvents="none"
                        className="absolute inset-0 items-center justify-center"
                    >
                        <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
                            {/* Subtle clockwise wedge fill matching web's conic-gradient */}
                            {progress >= 0.9999 ? (
                                <Circle
                                    cx={center}
                                    cy={center}
                                    r={sweepRadius}
                                    fill={colors.primary}
                                    fillOpacity={0.12}
                                />
                            ) : wedgePath ? (
                                <Path d={wedgePath} fill={colors.primary} fillOpacity={0.12} />
                            ) : null}

                            {/* Track hairline */}
                            <Circle
                                cx={center}
                                cy={center}
                                r={ringRadius}
                                stroke={colors.primary}
                                strokeOpacity={0.16}
                                strokeWidth={RING_STROKE_WIDTH}
                                fill="none"
                            />

                            {/* Active progress arc */}
                            {progress > 0 ? (
                                <Circle
                                    cx={center}
                                    cy={center}
                                    r={ringRadius}
                                    stroke={colors.primary}
                                    strokeWidth={RING_STROKE_WIDTH}
                                    strokeLinecap="round"
                                    strokeDasharray={`${circumference} ${circumference}`}
                                    strokeDashoffset={dashOffset}
                                    rotation={-90}
                                    origin={`${center}, ${center}`}
                                    fill="none"
                                />
                            ) : null}
                        </Svg>
                    </View>

                    {/* Centered Play/Pause glyph */}
                    {status.playing ? (
                        <Pause size={iconSize} color={colors.primary} fill={colors.primary} />
                    ) : (
                        <View style={{ marginLeft: playGlyphOffset(iconSize) }}>
                            <Play size={iconSize} color={colors.primary} fill={colors.primary} />
                        </View>
                    )}
                </Pressable>
            </AnimatedView>
        </View>
    );
}
