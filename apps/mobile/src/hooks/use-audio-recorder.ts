import {
    getRecordingPermissionsAsync,
    RecordingPresets,
    requestRecordingPermissionsAsync,
    setAudioModeAsync,
    useAudioRecorder as useExpoAudioRecorder,
    useAudioRecorderState,
    type RecordingOptions,
} from 'expo-audio';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PROMPT_MAX_DURATION_MS } from '@vox-pop/shared/types/audio-limits';

import {
    createLevelBuffer,
    normalizeMeteringDb,
    pushLevel,
    WAVEFORM_BAR_COUNT,
} from '@/lib/recording-levels';

/**
 * Microphone recording, on `expo-audio`.
 *
 * Replaces the `expo-av` hook deleted with the previous app (b49cae88).
 * `expo-av` is gone from the SDK; the shapes are close enough to recognise and
 * different enough that this is a rewrite — `Audio.Recording.createAsync` with a
 * status callback became a recorder object plus a polling state hook.
 *
 * ## Permission timing
 *
 * The permission is requested **when the user taps record**, never on mount.
 * A permission dialog that appears because a screen rendered is the single most
 * reliable way to get denied: it arrives with no context, so the honest answer
 * is "no". Asking at the tap means the system dialog lands on top of a screen
 * that has already said what it wants the microphone for, and the OS prompt
 * itself carries the explanation from `app.json`'s
 * `expo-audio.microphonePermission`.
 *
 * `canAskAgain: false` is reported as `blocked` rather than `denied`, because
 * the two need different UI: one offers the button again, the other has to send
 * the user to system settings.
 */

/**
 * `HIGH_QUALITY`, with metering on.
 *
 * The preset matters for more than fidelity: on Android it records `.m4a`
 * (MPEG-4 / AAC), which is in the BFF's allowed MIME set.
 * `RecordingPresets.LOW_QUALITY` would produce `.3gp`/AMR-NB, which is not — see
 * `lib/audio-mime.ts`, which fails loudly on it rather than guessing.
 *
 * `isMeteringEnabled` is what populates `RecorderState.metering`; without it the
 * waveform is a flat line with no error anywhere.
 */
const RECORDING_OPTIONS: RecordingOptions = {
    ...RecordingPresets.HIGH_QUALITY,
    isMeteringEnabled: true,
};

/** How often the recorder is polled — one waveform bar per tick. */
const POLL_INTERVAL_MS = 100;

/**
 * Hard stop for a single recording.
 *
 * This hook only ever records **prompts** (`use-create-prompt.ts` is its one
 * consumer — replies reach this app as voicemail, captured on the phone line),
 * so it takes the prompt cap.
 *
 * It used to be a local ten minutes, chosen against the BFF's 25MB upload limit
 * — a technical ceiling, not a product one, and one of four different answers
 * the tree gave to the same question. The number now comes from
 * `@vox-pop/shared/types/audio-limits`, which is where it is decided and why.
 * Re-exported rather than inlined at the two call sites below so
 * `RecordingPanel`'s countdown import keeps working.
 */
export const MAX_RECORDING_MS = PROMPT_MAX_DURATION_MS;

export type MicPermission = 'unknown' | 'granted' | 'denied' | 'blocked';

export interface CompletedRecording {
    uri: string;
    durationMs: number;
}

export interface UseAudioRecorderResult {
    /** True while the mic is live. */
    isRecording: boolean;
    /** Elapsed ms of the in-progress recording, or of the finished one. */
    durationMs: number;
    /** `WAVEFORM_BAR_COUNT` levels in `0..1`, newest last. */
    levels: number[];
    /** The finished recording, or null before the first stop / after a discard. */
    recording: CompletedRecording | null;
    permission: MicPermission;
    /** Set when the mic could not be started. Cleared by the next attempt. */
    error: string | null;
    /** Requests permission if needed, then starts. Safe to call twice. */
    startRecording: () => Promise<void>;
    /** Stops and publishes the result to `recording`. */
    stopRecording: () => Promise<void>;
    /** Throws away the finished recording and resets to idle. */
    discardRecording: () => void;
    /** Adopt a recording captured elsewhere — used to restore a saved draft. */
    adoptRecording: (recording: CompletedRecording) => void;
}

export function useAudioRecorder(): UseAudioRecorderResult {
    const recorder = useExpoAudioRecorder(RECORDING_OPTIONS);
    const recorderState = useAudioRecorderState(recorder, POLL_INTERVAL_MS);

    const [levels, setLevels] = useState<number[]>(() => createLevelBuffer());
    const [recording, setRecording] = useState<CompletedRecording | null>(null);
    const [permission, setPermission] = useState<MicPermission>('unknown');
    const [error, setError] = useState<string | null>(null);

    /**
     * The last duration the poller saw while recording.
     *
     * `stop()` resets `durationMillis` to 0 before we can read it, so the value
     * has to be captured on the way past. A ref rather than state: it is written
     * ten times a second and read once.
     */
    const lastDurationRef = useRef(0);
    /** Guards against a double-tap starting two recordings. */
    const startingRef = useRef(false);

    /*
     * NOTE: the callbacks below branch on `recorder.isRecording` — the live
     * property on the recorder object — and NOT on `recorderState.isRecording`.
     * The latter is a 100ms poll (`useAudioRecorderState` only re-renders when a
     * field actually moves), so for up to one tick after `record()` it still
     * reads false. Guarding `stopRecording` on it means a stop tapped in that
     * window silently does nothing and the mic stays open. The polled value is
     * for RENDERING; the live one is for deciding.
     */

    // Feed the waveform. Runs off the poll tick rather than its own timer, so
    // the bars and the clock can never disagree about whether we are recording.
    const [lastLevelTick, setLastLevelTick] = useState<{
        durationMillis: number;
        metering: number | undefined;
    } | null>(null);
    if (
        recorderState.isRecording &&
        (lastLevelTick === null ||
            lastLevelTick.durationMillis !== recorderState.durationMillis ||
            lastLevelTick.metering !== recorderState.metering)
    ) {
        setLastLevelTick({
            durationMillis: recorderState.durationMillis,
            metering: recorderState.metering,
        });
        setLevels((current) =>
            pushLevel(current, normalizeMeteringDb(recorderState.metering), WAVEFORM_BAR_COUNT),
        );
    }

    useEffect(() => {
        if (!recorderState.isRecording) return;
        lastDurationRef.current = recorderState.durationMillis;
    }, [recorderState.isRecording, recorderState.durationMillis]);

    const stopRecording = useCallback(async () => {
        if (!recorder.isRecording) return;
        // Read the duration BEFORE stopping — see `lastDurationRef`.
        const durationMs = Math.max(lastDurationRef.current, recorder.currentTime * 1000);

        try {
            await recorder.stop();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Recording could not be stopped.');
            return;
        } finally {
            // Release the recording route regardless — leaving `allowsRecording`
            // on ducks playback and holds the mic against other apps.
            await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
        }

        const uri = recorder.uri;
        if (!uri) {
            setError('The recording finished but produced no audio file.');
            return;
        }
        setRecording({ uri, durationMs });
    }, [recorder]);

    // Hard cap. Auto-stop rather than refuse to continue: a recording that
    // silently stops at the limit still leaves the user with what they said.
    useEffect(() => {
        if (!recorderState.isRecording) return;
        if (recorderState.durationMillis < MAX_RECORDING_MS) return;
        const timer = setTimeout(() => {
            void stopRecording();
        }, 0);
        return () => clearTimeout(timer);
    }, [recorderState.isRecording, recorderState.durationMillis, stopRecording]);

    /**
     * Check, then ask. Only ever called from `startRecording`, i.e. from a tap.
     */
    const ensurePermission = useCallback(async (): Promise<boolean> => {
        const current = await getRecordingPermissionsAsync();
        if (current.granted) {
            setPermission('granted');
            return true;
        }
        if (!current.canAskAgain) {
            // Android has stopped showing the dialog. Only system settings can
            // undo this, so the UI has to say so instead of offering the button.
            setPermission('blocked');
            return false;
        }

        const next = await requestRecordingPermissionsAsync();
        if (next.granted) {
            setPermission('granted');
            return true;
        }
        setPermission(next.canAskAgain ? 'denied' : 'blocked');
        return false;
    }, []);

    const startRecording = useCallback(async () => {
        if (startingRef.current || recorder.isRecording) return;
        startingRef.current = true;
        setError(null);

        try {
            const allowed = await ensurePermission();
            if (!allowed) return;

            await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
            // Required before every `record()`, not just the first: after a
            // `stop()` the recorder needs a fresh output file.
            await recorder.prepareToRecordAsync();

            lastDurationRef.current = 0;
            setLevels(createLevelBuffer());
            setRecording(null);
            recorder.record();
        } catch (err) {
            setError(
                err instanceof Error
                    ? `Recording couldn't start: ${err.message}`
                    : "Recording couldn't start.",
            );
            await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
        } finally {
            startingRef.current = false;
        }
    }, [ensurePermission, recorder]);

    const discardRecording = useCallback(() => {
        setRecording(null);
        setLevels(createLevelBuffer());
        lastDurationRef.current = 0;
        // The file stays in the app cache — deleting it would need
        // `expo-file-system`, which is not a dependency. Android reclaims the
        // cache directory on its own. See `services/prompt-draft.ts`.
    }, []);

    const adoptRecording = useCallback((next: CompletedRecording) => {
        setRecording(next);
        lastDurationRef.current = next.durationMs;
    }, []);

    // Leaving the screen mid-recording must not leave the mic held. `expo-audio`
    // releases the recorder object itself; the audio MODE is ours to put back.
    useEffect(() => {
        return () => {
            try {
                if (recorder.isRecording) void recorder.stop().catch(() => {});
            } catch {
                // The shared object may already have been released by the time
                // this runs; reading `isRecording` off it then throws.
            }
            void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
        };
    }, [recorder]);

    return {
        isRecording: recorderState.isRecording,
        durationMs: recorderState.isRecording
            ? recorderState.durationMillis
            : (recording?.durationMs ?? 0),
        levels,
        recording,
        permission,
        error,
        startRecording,
        stopRecording,
        discardRecording,
        adoptRecording,
    };
}
