import { useReducer, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';

// 1. State Interface and Action Types

/**
 * Defines the shape of the state for the prompt creation process.
 */
interface PromptCreationState {
  audioBlob: Blob | null;
  isRecording: boolean;
  isLoading: boolean;
  title: string;
  description: string;
  error: string | null;
  promptSubmitted: boolean;
  newPromptId: string | null;
  setAsGreeting: boolean;
  /**
   * Whether to publish this prompt to the user's AT Protocol PDS after
   * creation. Off by default. The form only enables the checkbox when
   * the user has a linked AT Proto identity; failures here are
   * non-fatal — the prompt persists locally either way and the user
   * sees a warning toast.
   */
  publishToAtproto: boolean;
}

/**
 * Defines the actions that can be dispatched to update the state.
 */
type PromptCreationAction =
  | { type: 'START_RECORDING' }
  | { type: 'STOP_RECORDING' }
  | { type: 'SET_AUDIO_BLOB'; payload: Blob | null }
  | { type: 'SET_TITLE'; payload: string }
  | { type: 'SET_DESCRIPTION'; payload: string }
  | { type: 'SET_AS_GREETING'; payload: boolean }
  | { type: 'SET_PUBLISH_TO_ATPROTO'; payload: boolean }
  | { type: 'SUBMIT_PROMPT' }
  | { type: 'PROMPT_SUBMITTED'; payload: string }
  | { type: 'SET_ERROR'; payload: string | null }
  | { type: 'RESET' };

// 2. Initial State

/**
 * The initial state for the prompt creation process.
 */
const initialState: PromptCreationState = {
  audioBlob: null,
  isRecording: false,
  isLoading: false,
  title: '',
  description: '',
  error: null,
  promptSubmitted: false,
  newPromptId: null,
  setAsGreeting: false,
  publishToAtproto: false,
};

// 3. Reducer Function

/**
 * The reducer function handles state transitions based on dispatched actions.
 * @param state - The current state.
 * @param action - The dispatched action.
 * @returns The new state.
 */
function promptCreationReducer(state: PromptCreationState, action: PromptCreationAction): PromptCreationState {
  switch (action.type) {
    case 'START_RECORDING':
      return { ...state, isRecording: true, error: null };
    case 'STOP_RECORDING':
      return { ...state, isRecording: false };
    case 'SET_AUDIO_BLOB':
      return { ...state, audioBlob: action.payload };
    case 'SET_TITLE':
      return { ...state, title: action.payload };
    case 'SET_DESCRIPTION':
      return { ...state, description: action.payload };
    case 'SET_AS_GREETING':
      return { ...state, setAsGreeting: action.payload };
    case 'SET_PUBLISH_TO_ATPROTO':
      return { ...state, publishToAtproto: action.payload };
    case 'SUBMIT_PROMPT':
      return { ...state, isLoading: true, error: null };
    case 'PROMPT_SUBMITTED':
      return { ...state, isLoading: false, promptSubmitted: true, newPromptId: action.payload };
    case 'SET_ERROR':
      return { ...state, isLoading: false, error: action.payload };
    case 'RESET':
      return initialState;
    default:
      return state;
  }
}

// 4. Custom Hook

/**
 * A comprehensive hook for managing the state and actions for creating a new prompt.
 * It handles the multi-step flow of recording audio, adding details, and submitting the prompt.
 * This hook encapsulates state management, user actions, and side effects (like Firebase interactions).
 *
 * @returns {{
 *   state: PromptCreationState,
 *   actions: {
 *     setStep: (step: number) => void,
 *     startRecording: () => void,
 *     stopRecording: () => void,
 *     setAudioBlob: (blob: Blob | null) => void,
 *     setTitle: (title: string) => void,
 *     setDescription: (description: string) => void,
 *     handleSubmitPrompt: () => Promise<void>,
 *     reset: () => void,
 *   }
 * }} - An object containing the current state and action dispatchers.
 */
export function usePromptCreation({
  onNavigateAway,
}: {
  /** Called instead of router.push('/dashboard') when the form should close.
   *  Used by the sheet overlay so the dashboard stays mounted. */
  onNavigateAway?: () => void;
} = {}) {
  const [state, dispatch] = useReducer(promptCreationReducer, initialState);
  const router = useRouter();
  // `POST /api/v1/prompts` requires Firebase auth (user-auth middleware on
  // core-api). Pre-cross-origin-flip, the bare `api` client happened to
  // work because same-origin fetches sent the `__session` cookie, and
  // apps/web routed `/prompts` to a same-origin handler that read it.
  // Post-flip (NEXT_PUBLIC_CORE_API_BASE_URL set, `api.phonicfactory.com`
  // as a separate origin from `voxpop.phonicfactory.com`), cookies aren't
  // sent cross-origin and the bare client attaches no Authorization
  // header → 401 → "Failed to create prompt" for every user. Switch to
  // `authenticatedApi.raw`, which attaches a fresh Firebase ID token via
  // the FirebaseAuthProvider's `getToken` callback. Matches the auth-
  // hygiene rule in CLAUDE.md ("protected `/api/v1/*` callers must use
  // `authenticatedApi`").
  const { authenticatedApi } = useAuth();

  // Action: Start the audio recording.
  const startRecording = useCallback(() => {
    dispatch({ type: 'START_RECORDING' });
  }, []);

  // Action: Stop the audio recording.
  const stopRecording = useCallback(() => {
    dispatch({ type: 'STOP_RECORDING' });
  }, []);

  // Action: Set the recorded audio blob.
  const setAudioBlob = useCallback((blob: Blob | null) => {
    dispatch({ type: 'SET_AUDIO_BLOB', payload: blob });
  }, []);

  // Action: Set the title of the prompt.
  const setTitle = useCallback((title: string) => {
    dispatch({ type: 'SET_TITLE', payload: title });
  }, []);

  // Action: Set the description of the prompt.
  const setDescription = useCallback((description: string) => {
    dispatch({ type: 'SET_DESCRIPTION', payload: description });
  }, []);

  // Action: Set whether to use as greeting.
  const setAsGreeting = useCallback((value: boolean) => {
    dispatch({ type: 'SET_AS_GREETING', payload: value });
  }, []);

  // Action: Set whether to publish to AT Protocol on create.
  const setPublishToAtproto = useCallback((value: boolean) => {
    dispatch({ type: 'SET_PUBLISH_TO_ATPROTO', payload: value });
  }, []);

  /**
   * Handles the submission of the prompt.
   * "Submit & Fly" pattern: validates, navigates to dashboard immediately with a toast,
   * and completes the upload + API call in the background.
   */
  const handleSubmitPrompt = useCallback(async () => {
    if (!state.audioBlob) {
      dispatch({ type: 'SET_ERROR', payload: 'Audio data is missing.' });
      return;
    }

    if (state.title.trim().length < 3) {
      dispatch({ type: 'SET_ERROR', payload: 'Title must be at least 3 characters long.' });
      return;
    }

    dispatch({ type: 'SUBMIT_PROMPT' });

    // Capture values before navigating away (state may reset)
    const audioBlob = state.audioBlob;
    const title = state.title;
    const description = state.description;
    const setAsGreeting = state.setAsGreeting;
    const publishToAtproto = state.publishToAtproto;
    const contentType = audioBlob.type || 'audio/webm';

    // Navigate immediately — don't wait for upload
    if (onNavigateAway) {
      onNavigateAway();
    } else {
      router.push('/dashboard');
    }
    const toastId = toast.loading('Saving your prompt...');

    // Clear drafts since we're committing
    sessionStorage.removeItem('createPromptDraft');
    import('idb-keyval').then(({ del }) => del('createPromptAudioDraft')).catch(() => {});

    // Background upload + API call
    try {
      // Upload through core-api's authenticated /audio/upload endpoint
      // rather than the Firebase client SDK. apps/web no longer touches
      // Firebase Storage for audio — Step A of specs/signed-url-migration.md.
      // The returned URL is path-based (no download token), so the eventual
      // storage.rules lockdown can take effect. `contentType` rides on the
      // blob; core-api derives the extension from the blob's MIME type.
      const { uploadAudioViaCore } = await import('@/lib/api/upload-audio');
      const ext = contentType.includes('mp4') || contentType.includes('m4a') ? 'm4a' : 'webm';
      const audioUrl = await uploadAudioViaCore(audioBlob, authenticatedApi.raw, `prompt.${ext}`);

      // POST /api/v1/prompts is JSON-only — core-api dropped multipart
      // body parsing in PR #413 (hexagonal refactor). The audio has
      // already been uploaded above, so the request body is just metadata.
      //
      // Typed as `promptId?: string` so a misbehaving response (envelope
      // present but data malformed) surfaces as an explicit error toast
      // rather than dispatching `PROMPT_SUBMITTED` with `payload: undefined`
      // and stranding the user.
      const { promptId: newPromptId } = await authenticatedApi.postData<{ promptId?: string }>(
        '/prompts',
        {
          title,
          description,
          audioUrl,
          setAsGreeting,
        },
      );

      if (!newPromptId) {
        throw new Error('Server response missing promptId.');
      }

      toast.success('Prompt created!', { id: toastId });
      dispatch({ type: 'PROMPT_SUBMITTED', payload: newPromptId });

      // Fire-and-forget AT Protocol publish if the user opted in.
      // Non-blocking: the local prompt is already saved; PDS failure
      // surfaces as a warning toast and doesn't roll back. apps/web's
      // route handler owns the DPoP session restore + putRecord.
      if (publishToAtproto) {
        const publishToastId = toast.loading('Publishing to AT Protocol…');
        authenticatedApi.postData<{ atUri?: string }>('/atproto/publish-prompt', { promptId: newPromptId })
          .then((res) => {
            if (res?.atUri) {
              toast.success('Published to AT Protocol', { id: publishToastId });
            } else {
              toast.dismiss(publishToastId);
            }
          })
          .catch((err) => {
            const message = err instanceof Error ? err.message : 'Failed to publish to AT Protocol';
            toast.warning(message, { id: publishToastId });
          });
      }

      // Request notification permission after prompt creation.
      // Natural moment — user just created something they'll want replies to.
      // FCM token registration is handled by PermissionCheckModal in the dashboard layout.
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
    } catch (error) {
      console.error('Error submitting prompt:', error);
      toast.error((error as Error).message || 'Failed to save prompt. Please try again.', { id: toastId });
      dispatch({ type: 'SET_ERROR', payload: (error as Error).message || 'Failed to submit prompt.' });
    }
  }, [state.audioBlob, state.title, state.description, state.setAsGreeting, state.publishToAtproto, router, onNavigateAway, authenticatedApi]);

  // Action: Reset the state to its initial values.
  const reset = useCallback(() => {
    sessionStorage.removeItem('createPromptDraft');
    dispatch({ type: 'RESET' });
  }, []);

  return {
    state,
    actions: {
      startRecording,
      stopRecording,
      setAudioBlob,
      setTitle,
      setDescription,
      setAsGreeting,
      setPublishToAtproto,
      handleSubmitPrompt,
      reset,
    },
  };
}
