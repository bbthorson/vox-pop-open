import { useReducer, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { isVoxPopBffConfigured } from '@vox-pop/web-api/client';
import type { AudioEmbed } from 'shared/types/audio';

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
  // Post-flip (NEXT_PUBLIC_CORE_API_BASE_URL set, `api.voxpop.audio`
  // as a separate origin from `inbox.voxpop.audio`), cookies aren't
  // sent cross-origin and the bare client attaches no Authorization
  // header → 401 → "Failed to create prompt" for every user. Uses
  // `authenticatedApi.raw`, which attaches a fresh token via the
  // AuthPort adapter's `getToken` (Phase C: was the FirebaseAuthProvider
  // callback). Matches the auth-hygiene rule in CLAUDE.md ("protected
  // `/api/v1/*` callers must use `authenticatedApi`").
  const authenticatedApi = useAuthenticatedApi();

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
   *
   * "Save-first" pattern (was "Submit & Fly" pre-2026-05-29 — see
   * `specs/drafts/post-roadmap-followups.md` § Bug 3 / PR #514). The
   * old order was: dispatch SUBMIT_PROMPT → router.push('/dashboard')
   * → background upload + POST. That caused two real problems:
   *
   *   1. The route-group transition `(focus)` → `(dashboard)` can fall
   *      back to a hard navigation in some browsers/Next configs. With
   *      the form still mounted and `audioBlob`/`title`/`description`
   *      still in state, the unsaved-changes `beforeunload` listener
   *      (CreatePromptForm.tsx) fired and the browser threw a native
   *      "Leave this page?" dialog right after the user clicked
   *      Publish. Confusing and broken-looking.
   *
   *   2. If the upload or POST failed, the user had already navigated
   *      away — the only surface was a toast on /dashboard with no
   *      retry path. The recorded audio was gone (form state lost).
   *
   * New order: await upload + POST inline, navigate ONLY on success.
   * `promptSubmitted` flips → form returns null → its `beforeunload`
   * effect cleanup runs and removes the listener BEFORE router.push,
   * so no native dialog. On error, the form stays mounted with the
   * error in the Alert, audio still in memory, user can retry without
   * re-recording.
   *
   * Trade-off: ~1–3s perceived delay between click and navigation
   * (the upload + POST round-trip), shown as a "Publishing..." spinner
   * on the submit button. Acceptable — the previous "instant" feel was
   * masking silently-broken creates.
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

    // Capture values up-front for use after async boundaries — even
    // though we no longer navigate before the await, keep the captures
    // so a state mutation racing the submit (e.g. typing one more
    // character while the request is in flight) can't change what
    // we're sending.
    const audioBlob = state.audioBlob;
    const title = state.title;
    const description = state.description;
    const setAsGreeting = state.setAsGreeting;
    const publishToAtproto = state.publishToAtproto;
    const contentType = audioBlob.type || 'audio/webm';

    const toastId = toast.loading('Saving your prompt...');

    try {
      // Upload through core-api's authenticated /audio/upload endpoint
      // rather than the Firebase client SDK. apps/web no longer touches
      // Firebase Storage for audio — Step A of specs/signed-url-migration.md.
      // The returned URL is path-based (no download token), so the eventual
      // storage.rules lockdown can take effect. `contentType` rides on the
      // blob; core-api derives the extension from the blob's MIME type.
      // Audio upload stays on core-api's `/audio/upload` regardless of which
      // create backend runs below — it returns a stored, path-based URL. On
      // the BFF path that URL becomes the Antiphony embed's `BlobRef.ref`
      // (Stream 4's "audio bytes → CDN via signed URL" is a later refinement;
      // the path URL is a valid ref today). `contentType` rides on the blob;
      // core-api derives the extension from its MIME type.
      const { uploadAudioViaCore, normalizeAudioMimeType } = await import('@vox-pop/web-api/upload-audio');
      const ext = contentType.includes('mp4') || contentType.includes('m4a') ? 'm4a' : 'webm';
      const filename = `prompt.${ext}`;
      const audioUrl = await uploadAudioViaCore(audioBlob, authenticatedApi.raw, filename);

      // Stream 4 F3: create-prompt writes to the Vox Pop BFF (→ Antiphony
      // `dev.antiphony.audio.post` root post) when the BFF is configured;
      // otherwise it stays on legacy core-api `/prompts`. Reversible,
      // ship-dark gate — mirrors the server-side `VOXPOP_API_BASE_URL`
      // read gate (F5). `newPromptId` is the id the rest of the flow keys
      // off (navigation, atproto publish); on the BFF path it's the
      // Antiphony post id, on the legacy path the legacy prompt id.
      const useBff = isVoxPopBffConfigured();

      let newPromptId: string;
      if (useBff) {
        // The BFF speaks Antiphony's `CreateAudioPostRequest`: `description`
        // is the post `text`, the uploaded audio is referenced as an
        // `AudioEmbed` (BlobRef). `setAsGreeting` is deliberately dropped —
        // the BFF has no per-prompt app-state field for it yet (see the
        // route's own doc comment); it's a follow-up, not a regression on
        // the load-bearing create loop.
        const embed: AudioEmbed = {
          $type: 'dev.antiphony.embed.audio',
          audio: {
            $type: 'blob',
            ref: audioUrl,
            // The upload stored the blob under the NORMALIZED type (codecs
            // stripped), so the ref must describe that, not the raw
            // `contentType` (`audio/webm;codecs=opus`) which would also fail
            // the BFF/Antiphony schema's exact MIME match.
            mimeType: normalizeAudioMimeType(contentType, filename),
            size: audioBlob.size,
          },
        };
        const { postId } = await authenticatedApi.voxPop.postData<{ postId?: string }>(
          '/prompts',
          { title, text: description, embed },
        );
        if (!postId) {
          throw new Error('Server response missing postId.');
        }
        newPromptId = postId;
      } else {
        // Legacy core-api path. POST /api/v1/prompts is JSON-only — core-api
        // dropped multipart body parsing in PR #413 (hexagonal refactor).
        // The audio has already been uploaded above, so the body is just
        // metadata. Typed as `promptId?: string` so a misbehaving response
        // (envelope present but data malformed) surfaces as an explicit
        // error toast rather than dispatching `PROMPT_SUBMITTED` with
        // `payload: undefined` and stranding the user.
        const { promptId } = await authenticatedApi.postData<{ promptId?: string }>(
          '/prompts',
          {
            title,
            description,
            audioUrl,
            setAsGreeting,
          },
        );
        if (!promptId) {
          throw new Error('Server response missing promptId.');
        }
        newPromptId = promptId;
      }

      toast.success('Prompt created!', { id: toastId });

      // Clear drafts NOW — only after a confirmed save. The previous
      // flow cleared them before the POST, which meant a failed POST
      // wiped the recovery copy in addition to losing the in-memory
      // state.
      sessionStorage.removeItem('createPromptDraft');
      import('idb-keyval').then(({ del }) => del('createPromptAudioDraft')).catch(() => {});

      // Flip `promptSubmitted` BEFORE navigating. The form's render
      // short-circuits to `null`, which triggers the unsaved-changes
      // `beforeunload` effect cleanup — so the browser native "Leave
      // this page?" dialog can't fire on the subsequent router.push.
      dispatch({ type: 'PROMPT_SUBMITTED', payload: newPromptId });

      // Navigate AFTER the save succeeded. This is the part of the
      // flow the rewrite specifically targets — under the old order,
      // this ran before the upload had even started.
      if (onNavigateAway) {
        onNavigateAway();
      } else {
        router.push('/dashboard');
      }

      // Fire-and-forget AT Protocol publish if the user opted in.
      // Non-blocking: the local prompt is already saved; PDS failure
      // surfaces as a warning toast and doesn't roll back. apps/web's
      // route handler owns the DPoP session restore + putRecord.
      // The toast surfaces from /dashboard since navigation has
      // already happened — `toast` is a global singleton.
      //
      // Legacy path only: `/atproto/publish-prompt` reads the prompt from
      // core-api by id to build the PDS record, so it can't publish a
      // BFF/Antiphony post (no legacy record exists for `newPromptId`).
      // Reworking publish-prompt to source the post from Antiphony is a
      // separate F3 follow-up; until then the opt-in is acknowledged with a
      // non-blocking notice rather than a failing call.
      if (publishToAtproto && !useBff) {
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
      } else if (publishToAtproto && useBff) {
        toast.info('Publishing to Bluesky for prompts created here is coming soon.');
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
      // Form stays mounted (no navigation has happened yet) — the
      // SET_ERROR dispatch surfaces the message in the in-form Alert
      // and `isLoading` flips back to false so the Publish button
      // re-enables. Drafts are deliberately NOT cleared, so a refresh
      // recovers the audio + metadata.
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
