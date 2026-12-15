import { useReducer, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import type { AudioEmbed } from 'shared/types/audio';
import { TIER_REQUIRED } from 'shared/types/features';
import { ApiError } from '@vox-pop/bff-client/client';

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
  /** Ask Antiphony to denoise the prompt audio. Creator Pro (`audio.voice-isolation`). */
  denoise: boolean;
  /**
   * Set when the BFF refused `denoise` at submit with `TIER_REQUIRED`. The form
   * pre-checks the tier with `useViewerTier`, but the two can disagree (a plan
   * lapsing mid-session), and this is what lets the form show the upsell
   * instead of echoing the server's 403 message.
   */
  denoiseRefused: boolean;
  /**
   * Show the prompt on the creator's public profile. On by default; unticking
   * it publishes the prompt unlisted, so it is never on the profile at all
   * (`docs/decisions/unlisted-prompts.md`).
   */
  listed: boolean;
  /**
   * Post as this organization, or as the creator when null. Whether an org
   * prompt may be unlisted is the org's call (`allowMemberUnlisting`,
   * `specs/organizations.md` § 3): the form offers `listed` only when the org
   * allows it, and the BFF refuses an unlisted create when it does not.
   */
  orgId: string | null;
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
  | { type: 'SET_DENOISE'; payload: boolean }
  | { type: 'SET_LISTED'; payload: boolean }
  | { type: 'SET_ORG'; payload: string | null }
  | { type: 'DENOISE_REFUSED' }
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
  denoise: false,
  denoiseRefused: false,
  listed: true,
  orgId: null,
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
    case 'SET_DENOISE':
      return { ...state, denoise: action.payload };
    case 'SET_LISTED':
      return { ...state, listed: action.payload };
    case 'SET_ORG':
      // Back to listed on every switch: a choice made for one context must not
      // carry into another whose rules differ.
      return { ...state, orgId: action.payload, listed: true };
    case 'DENOISE_REFUSED':
      // Untick it, so the next Publish goes through without it rather than
      // hitting the same refusal. The recording and fields stay put.
      return { ...state, isLoading: false, denoise: false, denoiseRefused: true, error: null };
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
 * This hook encapsulates state management, user actions, and side effects (like the BFF calls that upload and create the prompt).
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
  // `POST /api/v1/prompts` requires a session token. The API is a separate origin
  // from the dashboard, so cookies are not sent with the request and the bare
  // `api` client would attach no Authorization header at all → 401 → "Failed to
  // create prompt" for every user. `authenticatedApi` attaches a fresh token via
  // the AuthPort adapter's `getToken`, per the auth-hygiene rule in CLAUDE.md
  // ("protected `/api/v1/*` callers must use `authenticatedApi`").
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

  // Action: Opt the prompt audio into denoising (Creator Pro).
  const setDenoise = useCallback((value: boolean) => {
    dispatch({ type: 'SET_DENOISE', payload: value });
  }, []);

  // Action: Show the prompt on the public profile, or publish it unlisted.
  const setListed = useCallback((value: boolean) => {
    dispatch({ type: 'SET_LISTED', payload: value });
  }, []);

  // Action: Post as an organization (or, with null, as yourself).
  const setOrgId = useCallback((value: string | null) => {
    dispatch({ type: 'SET_ORG', payload: value });
  }, []);

  // Action: Set whether to use as greeting.
  const setAsGreeting = useCallback((value: boolean) => {
    dispatch({ type: 'SET_AS_GREETING', payload: value });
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
    const denoise = state.denoise;
    const orgId = state.orgId;
    const listed = state.listed;
    // NOTE: `state.setAsGreeting` is captured by the form but not sent — the BFF
    // has no per-prompt greeting flag yet. The checkbox still drives the
    // telephony greeting via voicemail routing, which is configured separately.
    const contentType = audioBlob.type || 'audio/webm';

    const toastId = toast.loading('Saving your prompt...');

    try {
      // Stream 4 F7 H: there is no longer a legacy branch here. Create-prompt
      // writes to the BFF (→ an Antiphony `dev.antiphony.audio.post` root post)
      // because `authenticatedApi` now targets the BFF, full stop — the
      // `isVoxPopBffConfigured()` gate that used to pick between the two
      // backends had nothing left to pick from once core-api came out from under
      // the browser client.
      //
      // Antiphony owns the bytes: it hashes them to a CID and hands back the
      // blob ref we embed verbatim. Nothing here hand-builds a `BlobRef`, and
      // nothing does MIME/size bookkeeping — the ref describes what Antiphony
      // actually stored.
      const { uploadAudioViaBff } = await import('@vox-pop/bff-client/upload-audio');
      const ext = contentType.includes('mp4') || contentType.includes('m4a') ? 'm4a' : 'webm';
      const blob = await uploadAudioViaBff(audioBlob, authenticatedApi.raw, `prompt.${ext}`);

      // The BFF speaks Antiphony's `CreateAudioPostRequest`: `description` is
      // the post `text`, the audio rides as an `AudioEmbed`. `setAsGreeting` is
      // still dropped — the BFF has no per-prompt app-state field for it (see
      // the route's doc comment); a follow-up, not a regression on the
      // load-bearing create loop.
      const embed: AudioEmbed = {
        $type: 'dev.antiphony.embed.audio',
        audio: blob,
      };
      // Typed as optional so a misbehaving response (envelope present, payload
      // malformed) surfaces as an error toast rather than dispatching
      // PROMPT_SUBMITTED with `payload: undefined` and stranding the user.
      const { postId, visibility } = await authenticatedApi.postData<{ postId?: string; visibility?: string }>(
        '/prompts',
        {
          title,
          text: description,
          embed,
          ...(denoise ? { processing: { denoise: true } } : {}),
          // Sent with the create, not as a PATCH after it, so the prompt is
          // never on the profile, even for a moment.
          ...(listed ? {} : { visibility: 'unlisted' }),
          ...(orgId ? { orgId } : {}),
        },
      );
      if (!postId) {
        throw new Error('Server response missing postId.');
      }
      const newPromptId = postId;

      // The BFF answers with the visibility that stuck. Asked for unlisted and
      // told public means the flag could not be recorded after the post was
      // made: say so, rather than leave the creator thinking it is hidden.
      if (!listed && visibility !== 'unlisted') {
        toast.warning('Prompt created, but it is on your profile. Unlist it from the prompt’s page.', {
          id: toastId,
        });
      } else {
        toast.success('Prompt created!', { id: toastId });
      }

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
      //
      // Destination (tech-debt #4b, step 3 "distribute" — archived to
      // docs/archive/tech-debt-resolved-2026H1.md): the newly created
      // prompt's own detail pane, with `share=1` asking that pane to lead with
      // the "Share this prompt" callout. Creating a prompt that nobody can
      // reach is a dead end, so the flow ends on distribution rather than on a
      // list the new prompt isn't even visible in.
      //
      // This used to be `router.push('/dashboard')`, which is doubly wrong now:
      // `/dashboard` is a legacy path that `next.config.mjs` 307-redirects to
      // `/` (a wasted round trip), and `/` with no `tab` param lands on the
      // Replies inbox — a different tab from the one holding the thing the user
      // just made.
      if (onNavigateAway) {
        onNavigateAway();
      } else {
        // An org prompt lands in the org's dashboard, where it is listed.
        const org = orgId ? `org=${encodeURIComponent(orgId)}&` : '';
        router.push(`/?${org}tab=prompts&promptId=${encodeURIComponent(newPromptId)}&share=1`);
      }

      // Request notification permission after prompt creation.
      // Natural moment — user just created something they'll want replies to.
      // FCM token registration is handled by PermissionCheckModal in the dashboard layout.
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
    } catch (error) {
      // A paid-feature refusal is not a failure to report — it is an upsell.
      // Branch on `code`, never on the message (server prose).
      if (error instanceof ApiError && error.status === 403 && error.code === TIER_REQUIRED) {
        toast.dismiss(toastId);
        dispatch({ type: 'DENOISE_REFUSED' });
        return;
      }
      console.error('Error submitting prompt:', error);
      toast.error((error as Error).message || 'Failed to save prompt. Please try again.', { id: toastId });
      // Form stays mounted (no navigation has happened yet) — the
      // SET_ERROR dispatch surfaces the message in the in-form Alert
      // and `isLoading` flips back to false so the Publish button
      // re-enables. Drafts are deliberately NOT cleared, so a refresh
      // recovers the audio + metadata.
      dispatch({ type: 'SET_ERROR', payload: (error as Error).message || 'Failed to submit prompt.' });
    }
    // `state.setAsGreeting` is deliberately NOT a dependency: this callback never
    // reads it (the BFF has no per-prompt greeting field — see the notes above),
    // so listing it only rebuilt the callback on a toggle that changes nothing
    // here. Re-add it if the flag ever starts being sent.
  }, [state.audioBlob, state.title, state.description, state.denoise, state.listed, state.orgId, router, onNavigateAway, authenticatedApi]);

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
      setDenoise,
      setListed,
      setOrgId,
      handleSubmitPrompt,
      reset,
    },
  };
}
