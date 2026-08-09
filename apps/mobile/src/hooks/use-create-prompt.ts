import { useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { toast } from '@/components/Toast';
import { useAudioRecorder } from '@/hooks/use-audio-recorder';
import { useDebounce } from '@/hooks/use-debounce';
import {
    canSubmitPrompt,
    createPromptReducer,
    describeCreatePromptError,
    initialCreatePromptState,
    isSubmitting,
    type CreatePromptState,
} from '@/lib/create-prompt-flow';
import { queryKeys } from '@/lib/query-keys';
import { uploadRecording } from '@/lib/upload-audio';
import { createPrompt } from '@/services/create-prompt';
import { clearPromptDraft, loadPromptDraft, savePromptDraft } from '@/services/prompt-draft';

/**
 * The create-prompt screen's brain: recorder + form fields + the two-step
 * submit + crash-recovery draft.
 *
 * The rules the submit follows (resume at the outstanding step, never re-upload
 * an already-stored blob, keep one idempotency key per draft) all live in the
 * pure `lib/create-prompt-flow.ts`, which is where they are tested. This hook is
 * the effects: what to call, in what order, and what to persist.
 *
 * **What is deliberately NOT here: AI title generation.** apps/web fills the
 * title and description from `useSpeechRecognition` + `generatePromptTitle`.
 * Both are browser APIs — the Web Speech API and Chrome's on-device Prompt API —
 * with no React Native equivalent short of streaming the audio to a
 * transcription service, which is a new BFF route and a new cost centre rather
 * than a port. The title field is typed by hand here.
 */

/** How long typing settles before the draft is rewritten to disk. */
const DRAFT_SAVE_DEBOUNCE_MS = 600;

export interface UseCreatePromptResult {
    recorder: ReturnType<typeof useAudioRecorder>;
    title: string;
    setTitle: (value: string) => void;
    description: string;
    setDescription: (value: string) => void;
    state: CreatePromptState;
    /** True once the form should be shown — i.e. a recording exists. */
    hasRecording: boolean;
    canSubmit: boolean;
    isSubmitting: boolean;
    /** Whether the retry button should say "Try again" rather than "Publish". */
    hasFailed: boolean;
    submit: () => Promise<void>;
    /** Drop the recording and the saved draft, back to a blank screen. */
    discard: () => void;
    /** True while the saved draft is being read on mount. */
    isRestoring: boolean;
    /** True when this session picked up a draft from a previous one. */
    restoredFromDraft: boolean;
}

export function useCreatePrompt(): UseCreatePromptResult {
    const recorder = useAudioRecorder();
    const queryClient = useQueryClient();

    const [title, setTitle] = useState('');
    const [description, setDescription] = useState('');
    const [isRestoring, setIsRestoring] = useState(true);
    const [restoredFromDraft, setRestoredFromDraft] = useState(false);

    const [state, dispatch] = useReducer(createPromptReducer, undefined, () =>
        initialCreatePromptState(randomUUID()),
    );

    // `adoptRecording` is stable, but listing the recorder object as a dep would
    // re-run the restore effect on every poll tick. Held in a ref instead.
    const adoptRecordingRef = useRef(recorder.adoptRecording);
    adoptRecordingRef.current = recorder.adoptRecording;

    // --- Restore ------------------------------------------------------------
    // A draft only exists if a previous session recorded something and did not
    // get a confirmed publish. Adopting its idempotency key (rather than the one
    // minted above) is what stops a resumed draft from publishing a second copy
    // of a post the previous run may already have created.
    useEffect(() => {
        let cancelled = false;
        void loadPromptDraft().then((draft) => {
            if (cancelled) return;
            if (draft) {
                adoptRecordingRef.current({ uri: draft.uri, durationMs: draft.durationMs });
                setTitle(draft.title);
                setDescription(draft.description);
                dispatch({ type: 'RESET', idempotencyKey: draft.idempotencyKey });
                setRestoredFromDraft(true);
            }
            setIsRestoring(false);
        });
        return () => {
            cancelled = true;
        };
    }, []);

    // --- Persist ------------------------------------------------------------
    // Written as soon as a recording exists, then rewritten as the text settles.
    // Erased only on a confirmed publish or an explicit discard, so every
    // failure path — including the app being killed mid-upload — leaves a way
    // back to the recording.
    const debouncedTitle = useDebounce(title, DRAFT_SAVE_DEBOUNCE_MS);
    const debouncedDescription = useDebounce(description, DRAFT_SAVE_DEBOUNCE_MS);
    const recordingUri = recorder.recording?.uri ?? null;
    const recordingDurationMs = recorder.recording?.durationMs ?? 0;

    useEffect(() => {
        if (isRestoring || recordingUri === null || state.stage === 'done') return;
        void savePromptDraft({
            uri: recordingUri,
            durationMs: recordingDurationMs,
            title: debouncedTitle,
            description: debouncedDescription,
            idempotencyKey: state.idempotencyKey,
            createdAt: Date.now(),
        });
    }, [
        isRestoring,
        recordingUri,
        recordingDurationMs,
        debouncedTitle,
        debouncedDescription,
        state.idempotencyKey,
        state.stage,
    ]);

    // --- Submit -------------------------------------------------------------
    const submit = useCallback(async () => {
        const recording = recorder.recording;
        if (recording == null) return;
        if (!canSubmitPrompt({ hasRecording: true, title, state })) return;

        dispatch({ type: 'SUBMIT' });

        // Captured up front so a keystroke landing while the request is in
        // flight can't change what was sent — the same guard apps/web keeps.
        const submittedTitle = title.trim();
        const submittedDescription = description.trim();
        const { uri, durationMs } = recording;

        // Step 1, skipped entirely when a prior attempt already stored the
        // bytes. This is the expensive half on a phone.
        let blob = state.blob;
        if (blob === null) {
            try {
                blob = await uploadRecording(uri);
                dispatch({ type: 'UPLOADED', blob });
            } catch (err) {
                dispatch({ type: 'FAILED', message: describeCreatePromptError(err, 'upload') });
                return;
            }
        }

        // Step 2. Retried with the same idempotency key, so an ambiguous
        // failure here can be retried without risking a duplicate prompt.
        try {
            const postId = await createPrompt({
                title: submittedTitle,
                description: submittedDescription,
                blob,
                durationMs,
                idempotencyKey: state.idempotencyKey,
            });
            dispatch({ type: 'CREATED', postId });
            // Only now is the recording safe to forget.
            await clearPromptDraft();
            void queryClient.invalidateQueries({ queryKey: queryKeys.prompts.all });
            toast.success('Prompt published');
        } catch (err) {
            dispatch({ type: 'FAILED', message: describeCreatePromptError(err, 'create') });
        }
    }, [recorder.recording, title, description, state, queryClient]);

    const discard = useCallback(() => {
        recorder.discardRecording();
        setTitle('');
        setDescription('');
        setRestoredFromDraft(false);
        dispatch({ type: 'RESET', idempotencyKey: randomUUID() });
        void clearPromptDraft();
    }, [recorder]);

    const hasRecording = recorder.recording != null;

    return {
        recorder,
        title,
        setTitle,
        description,
        setDescription,
        state,
        hasRecording,
        canSubmit: canSubmitPrompt({ hasRecording, title, state }),
        isSubmitting: isSubmitting(state),
        hasFailed: state.error !== null,
        submit,
        discard,
        isRestoring,
        restoredFromDraft,
    };
}
