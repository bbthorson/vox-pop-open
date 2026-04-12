import { useState, useRef, useCallback, useEffect } from 'react';
import { Audio } from 'expo-av';

interface UseAudioRecorderReturn {
    isRecording: boolean;
    recordingUri: string | null;
    duration: number;
    metering: number;
    startRecording: () => Promise<void>;
    stopRecording: () => Promise<void>;
    clearRecording: () => void;
}

export function useAudioRecorder(): UseAudioRecorderReturn {
    const recordingRef = useRef<Audio.Recording | null>(null);
    const [isRecording, setIsRecording] = useState(false);
    const [recordingUri, setRecordingUri] = useState<string | null>(null);
    const [duration, setDuration] = useState(0);
    const [metering, setMetering] = useState(0);
    const [permissionResponse, requestPermission] = Audio.usePermissions();

    const startRecording = useCallback(async () => {
        try {
            if (permissionResponse?.status !== 'granted') {
                await requestPermission();
            }

            await Audio.setAudioModeAsync({
                allowsRecordingIOS: true,
                playsInSilentModeIOS: true,
            });

            const { recording } = await Audio.Recording.createAsync(
                {
                    ...Audio.RecordingOptionsPresets.HIGH_QUALITY,
                    isMeteringEnabled: true,
                },
                (status) => {
                    if (status.isRecording && status.metering !== undefined) {
                        // metering is in dB (typically -160 to 0), normalize to 0-1
                        const db = status.metering;
                        const normalized = Math.max(0, Math.min(1, (db + 60) / 60));
                        setMetering(normalized);
                    }
                    if (status.isRecording) {
                        setDuration(status.durationMillis || 0);
                    }
                },
                100, // update interval in ms
            );
            recordingRef.current = recording;
            setIsRecording(true);
            setRecordingUri(null);
            setMetering(0);
        } catch (err) {
            console.error('Failed to start recording', err);
        }
    }, [permissionResponse, requestPermission]);

    const stopRecording = useCallback(async () => {
        if (!recordingRef.current) return;

        const recording = recordingRef.current;
        recordingRef.current = null;
        setIsRecording(false);
        setMetering(0);

        await recording.stopAndUnloadAsync();
        await Audio.setAudioModeAsync({ allowsRecordingIOS: false });

        const status = await recording.getStatusAsync();
        setDuration(status.durationMillis || 0);

        const uri = recording.getURI();
        setRecordingUri(uri);
    }, []);

    // Clean up recording on unmount to prevent leaked audio sessions
    useEffect(() => {
        return () => {
            if (recordingRef.current) {
                recordingRef.current.stopAndUnloadAsync().catch((err) => {
                    console.error('Failed to clean up recording on unmount', err);
                });
                recordingRef.current = null;
                setIsRecording(false);
                setMetering(0);
            }
        };
    }, []);

    const clearRecording = useCallback(() => {
        setRecordingUri(null);
        setDuration(0);
        setMetering(0);
    }, []);

    return { isRecording, recordingUri, duration, metering, startRecording, stopRecording, clearRecording };
}
