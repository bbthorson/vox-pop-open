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
      const { auth } = await import('@/lib/firebase/client');
      const { uploadAudio, getPromptStoragePath } = await import('@/lib/storage-client');

      const user = auth.currentUser;
      if (!user) throw new Error('User not authenticated');

      const storagePath = getPromptStoragePath(user.uid);
      const { url: audioUrl } = await uploadAudio(audioBlob, storagePath, { contentType });

      const formData = new FormData();
      formData.append('title', title);
      formData.append('description', description);
      formData.append('audioUrl', audioUrl);
      formData.append('setAsGreeting', String(setAsGreeting));

      const response = await authenticatedApi.raw('/prompts', {
        method: 'POST',
        body: formData,
      });

      const result = await response.json();
      // POST /prompts returns `{ success: true, data: { promptId } }`
      // post envelope-Phase-1b. `authenticatedApi.raw` is used here (not
      // `postData`) because the body is FormData, not JSON — manual unwrap.
      //
      // Fallback to top-level `result.promptId` covers the
      // Idempotency-Key deploy-window: a pre-Phase-1b retry within
      // the 24h Firestore cache returns the old shape.
      const newPromptId: string | undefined = result?.data?.promptId ?? result?.promptId;

      if (response.ok && newPromptId) {
        toast.success('Prompt created!', { id: toastId });
        dispatch({ type: 'PROMPT_SUBMITTED', payload: newPromptId });

        // Request notification permission after prompt creation.
        // Natural moment — user just created something they'll want replies to.
        // FCM token registration is handled by PermissionCheckModal in the dashboard layout.
        if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
          Notification.requestPermission().catch(() => {});
        }
      } else {
        throw new Error(result.message || 'Failed to create prompt');
      }
    } catch (error) {
      console.error('Error submitting prompt:', error);
      toast.error((error as Error).message || 'Failed to save prompt. Please try again.', { id: toastId });
      dispatch({ type: 'SET_ERROR', payload: (error as Error).message || 'Failed to submit prompt.' });
    }
  }, [state.audioBlob, state.title, state.description, state.setAsGreeting, router, onNavigateAway, authenticatedApi]);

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
      handleSubmitPrompt,
      reset,
    },
  };
}
