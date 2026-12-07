import { useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { toast } from '@/components/Toast';
import { useAudioRecorder } from '@/hooks/use-audio-recorder';
import { useDebounce } from '@/hooks/use-debounce';
import { useProfile } from '@/hooks/use-profile';
import {
    canSubmitPrompt,
    createPromptReducer,
    DENOISE_REFUSED_MESSAGE,
    describeCreatePromptError,
    initialCreatePromptState,
    isDenoiseRefusal,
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
 * **What is deliberately NOT here: AI title generation.** apps/web offers
 * a suggested title from `useSpeechRecognition` + `generatePromptTitle`.
 * Both are browser APIs — the Web Speech API and Chrome's on-device Prompt API —
 * with no React Native equivalent short of streaming the audio to a
 * transcription service, which is a new BFF route and a new cost centre rather
 * than a port. The title field is typed by hand here.
 *
 * **Noise removal** (`audio.voice-isolation`, Creator Pro) is here, as on web.
 * The viewer's tier is read from the profile this app already holds — copy, not
 * the gate: `POST /prompts` refuses `processing.denoise` for a free account
 * whatever this says. It only decides whether the screen offers the switch or
 * the upsell, so nobody turns on something that becomes a 403 at Publish.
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
    /** Whether to ask Antiphony to strip background noise on publish. */
    denoise: boolean;
    setDenoise: (value: boolean) => void;
    /**
     * Offer the switch (`'toggle'`), the upsell in its place (`'upsell'`), or
     * nothing while the tier is still unknown (`'loading'`). Also `'upsell'`
     * after a submit-time refusal, when the tier read was stale.
     */
    denoiseOffer: 'loading' | 'toggle' | 'upsell';
}

export function useCreatePrompt(): UseCreatePromptResult {
    const recorder = useAudioRecorder();
    const queryClient = useQueryClient();

    const [title, setTitle] = useState('');
    const [description, setDescription] = useState('');
    const [isRestoring, setIsRestoring] = useState(true);
    const [restoredFromDraft, setRestoredFromDraft] = useState(false);
    // Not saved with the draft: it is a one-tap choice, and a restored draft
    // re-offering it unticked is safer than silently re-sending a paid request.
    const [denoise, setDenoise] = useState(false);
    const [denoiseRefused, setDenoiseRefused] = useState(false);

    // Fails to the upsell on error, like web's `useViewerTier`: showing an
    // upsell to someone who paid is a visible annoyance, hiding it from someone
    // who hasn't is a dead end that ends in a 403.
    const profile = useProfile();
    const denoiseOffer: UseCreatePromptResult['denoiseOffer'] = profile.isPending
        ? 'loading'
        : profile.data?.tier === 'creator_pro' && !denoiseRefused
          ? 'toggle'
          : 'upsell';

    const [state, dispatch] = useReducer(createPromptReducer, undefined, () =>
        initialCreatePromptState(randomUUID()),
    );

    // `adoptRecording` is stable, but listing the recorder object as a dep would
    // re-run the restore effect on every poll tick. Held in a ref instead.
    const adoptRecordingRef = useRef(recorder.adoptRecording);
    useEffect(() => {
        adoptRecordingRef.current = recorder.adoptRecording;
    }, [recorder.adoptRecording]);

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
    const submitGenRef = useRef(0);

    const submit = useCallback(async () => {
        const recording = recorder.recording;
        if (recording == null) return;
        if (!canSubmitPrompt({ hasRecording: true, title, state })) return;

        const gen = submitGenRef.current;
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
                if (submitGenRef.current !== gen) return;
                dispatch({ type: 'UPLOADED', blob });
            } catch (err) {
                if (submitGenRef.current !== gen) return;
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
                denoise: denoiseOffer === 'toggle' && denoise,
            });
            if (submitGenRef.current !== gen) return;
            dispatch({ type: 'CREATED', postId });
            // Only now is the recording safe to forget.
            await clearPromptDraft();
            void queryClient.invalidateQueries({ queryKey: queryKeys.prompts.all });
            toast.success('Prompt published');
        } catch (err) {
            if (submitGenRef.current !== gen) return;
            // The noise-removal gate, not a failure: swap the switch for the
            // upsell and let the next press publish without it. The blob is
            // kept, so that press does not re-upload.
            if (isDenoiseRefusal(err)) {
                setDenoise(false);
                setDenoiseRefused(true);
                dispatch({ type: 'FAILED', message: DENOISE_REFUSED_MESSAGE });
                return;
            }
            dispatch({ type: 'FAILED', message: describeCreatePromptError(err, 'create') });
        }
    }, [recorder.recording, title, description, state, queryClient, denoise, denoiseOffer]);

    const discard = useCallback(() => {
        submitGenRef.current += 1;
        recorder.discardRecording();
        setTitle('');
        setDescription('');
        setRestoredFromDraft(false);
        setDenoise(false);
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
        denoise,
        setDenoise,
        denoiseOffer,
    };
}
