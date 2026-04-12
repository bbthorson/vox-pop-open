import { useEffect, useRef } from 'react';
import { View, Text, TouchableOpacity, Animated, StyleSheet } from 'react-native';
import { Mic } from 'lucide-react-native';
import { colors, fonts } from '../theme';
import { formatDuration } from '../lib/format';

interface RecordButtonProps {
    isRecording: boolean;
    duration: number;
    onPress: () => void;
}

export default function RecordButton({ isRecording, duration, onPress }: RecordButtonProps) {
    const pulseAnim = useRef(new Animated.Value(1)).current;
    const glowOpacity = useRef(new Animated.Value(0)).current;
    const pulseRef = useRef<Animated.CompositeAnimation | null>(null);

    useEffect(() => {
        if (isRecording) {
            const animation = Animated.loop(
                Animated.sequence([
                    Animated.parallel([
                        Animated.timing(pulseAnim, {
                            toValue: 1.3,
                            duration: 1000,
                            useNativeDriver: true,
                        }),
                        Animated.timing(glowOpacity, {
                            toValue: 0.6,
                            duration: 1000,
                            useNativeDriver: true,
                        }),
                    ]),
                    Animated.parallel([
                        Animated.timing(pulseAnim, {
                            toValue: 1,
                            duration: 1000,
                            useNativeDriver: true,
                        }),
                        Animated.timing(glowOpacity, {
                            toValue: 0.15,
                            duration: 1000,
                            useNativeDriver: true,
                        }),
                    ]),
                ]),
            );
            pulseRef.current = animation;
            animation.start();
        } else {
            pulseRef.current?.stop();
            pulseAnim.setValue(1);
            glowOpacity.setValue(0);
        }

        return () => {
            pulseRef.current?.stop();
        };
    }, [isRecording, pulseAnim, glowOpacity]);

    return (
        <View style={styles.wrapper}>
            <View style={styles.buttonContainer}>
                {/* Pulsing ring behind the button */}
                <Animated.View
                    style={[
                        styles.pulseRing,
                        {
                            transform: [{ scale: pulseAnim }],
                            opacity: glowOpacity,
                        },
                    ]}
                />
                <TouchableOpacity
                    style={[styles.button, isRecording && styles.buttonRecording]}
                    onPress={onPress}
                    activeOpacity={0.7}
                >
                    <Mic
                        size={28}
                        color={colors.white}
                        strokeWidth={2.5}
                    />
                </TouchableOpacity>
            </View>
            <Text style={[styles.duration, isRecording && styles.durationRecording]}>
                {isRecording ? formatDuration(duration) : 'Tap to record'}
            </Text>
        </View>
    );
}

const BUTTON_SIZE = 72;
const RING_SIZE = 92;

const styles = StyleSheet.create({
    wrapper: {
        alignItems: 'center',
        paddingVertical: 12,
    },
    buttonContainer: {
        width: RING_SIZE,
        height: RING_SIZE,
        justifyContent: 'center',
        alignItems: 'center',
    },
    pulseRing: {
        position: 'absolute',
        width: RING_SIZE,
        height: RING_SIZE,
        borderRadius: RING_SIZE / 2,
        backgroundColor: colors.primary,
    },
    button: {
        width: BUTTON_SIZE,
        height: BUTTON_SIZE,
        borderRadius: BUTTON_SIZE / 2,
        backgroundColor: colors.primary,
        justifyContent: 'center',
        alignItems: 'center',
        elevation: 4,
        shadowColor: colors.shadow,
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.2,
        shadowRadius: 4,
    },
    buttonRecording: {
        backgroundColor: colors.primary,
    },
    duration: {
        marginTop: 12,
        fontSize: fonts.sm,
        color: colors.mutedForeground,
    },
    durationRecording: {
        color: colors.primary,
        fontWeight: '600',
        fontVariant: ['tabular-nums'],
    },
});
