import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { usePromptCreation } from './use-prompt-creation';

// Mock Next.js navigation. Hoist a stable `push` so save-first ordering
// invariants are assertable (e.g. push must NOT run on POST failure, must
// run AFTER postData on success).
const mockRouterPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockRouterPush,
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
  }),
}));

// Audio upload now goes through core-api's authenticated /audio/upload
// endpoint via `uploadAudioViaCore` (Step A of the signed-URL migration) —
// apps/web no longer touches the Firebase client SDK for audio. Mock it to
// return a path-based (token-free) URL.
const mockUploadAudioViaCore = vi.fn().mockResolvedValue(
  'https://storage.googleapis.com/bucket/audio/user123/123.webm',
);
// `normalizeAudioMimeType` is a pure helper the hook uses to build the embed's
// BlobRef.mimeType — faithful mock mirroring the real rule (base type kept if
// audio/*, else derived from the filename extension).
vi.mock('@vox-pop/web-api/upload-audio', () => ({
  uploadAudioViaCore: mockUploadAudioViaCore,
  normalizeAudioMimeType: (blobType: string | undefined, filename: string): string => {
    const base = (blobType || '').split(';')[0].trim();
    if (base.startsWith('audio/')) return base;
    return filename.endsWith('.m4a') ? 'audio/m4a' : 'audio/webm';
  },
}));

// Stub the auth hook. `authenticatedApi.postData('/prompts', ...)` returns
// the unwrapped envelope's `data`; `authenticatedApi.raw` is passed through
// to `uploadAudioViaCore` (mocked above, so its identity is all that's
// asserted).
const mockApiPostData = vi.fn().mockResolvedValue({ promptId: 'prompt789' });
const mockApiRaw = vi.fn();
// Stream 4 F3 BFF path: create-prompt calls `authenticatedApi.voxPop.postData`
// when the BFF is configured (NEXT_PUBLIC_VOXPOP_API_BASE_URL set). Returns the
// unwrapped `{ postId }`.
const mockVoxPopPostData = vi.fn().mockResolvedValue({ postId: 'antiphony-post-1' });
// The hook now gets its client from `useAuthenticatedApi()` (Phase C),
// not `useAuth().authenticatedApi` — mock the new hook.
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({
    postData: mockApiPostData,
    raw: mockApiRaw,
    voxPop: { postData: mockVoxPopPostData },
  }),
}));

// `isVoxPopBffConfigured()` reads NEXT_PUBLIC_VOXPOP_API_BASE_URL at call time.
// Import the real module (not mocked) so the gate reflects the env var below.

describe('usePromptCreation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: BFF unset ⇒ the legacy core-api create path. The BFF test
    // below sets this var explicitly and restores it after.
    delete process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL;
  });

  it('uploads audio through core-api (uploadAudioViaCore), not the Firebase SDK', async () => {
    const { result } = renderHook(() => usePromptCreation());

    const testBlob = new Blob(['test-audio'], { type: 'audio/webm' });

    await act(async () => {
      result.current.actions.setAudioBlob(testBlob);
      result.current.actions.setTitle('Test Prompt');
    });

    await act(async () => {
      await result.current.actions.handleSubmitPrompt();
    });

    // Routed through the core-api upload helper, passing the auth client's
    // `raw` verb (multipart) and a filename derived from the blob MIME type.
    expect(mockUploadAudioViaCore).toHaveBeenCalledWith(
      testBlob,
      mockApiRaw,
      expect.stringMatching(/\.(webm|m4a)$/),
    );
  });

  it('sends a JSON body (NOT FormData) to POST /prompts', async () => {
    // Regression test for the #489 bug where the client sent
    // multipart/form-data to /prompts while core-api only accepts JSON.
    // The metadata POST must stay JSON (the binary upload is a separate
    // multipart call to /audio/upload, handled by uploadAudioViaCore).
    const { result } = renderHook(() => usePromptCreation());

    const testBlob = new Blob(['test-audio'], { type: 'audio/webm' });
    await act(async () => {
      result.current.actions.setAudioBlob(testBlob);
      result.current.actions.setTitle('Test Prompt');
      result.current.actions.setDescription('A description');
      result.current.actions.setAsGreeting(true);
    });

    await act(async () => {
      await result.current.actions.handleSubmitPrompt();
    });

    expect(mockApiPostData).toHaveBeenCalledWith(
      '/prompts',
      {
        title: 'Test Prompt',
        description: 'A description',
        // The audioUrl is whatever uploadAudioViaCore returned (path-based).
        audioUrl: 'https://storage.googleapis.com/bucket/audio/user123/123.webm',
        setAsGreeting: true,
      },
    );
    // Belt-and-suspenders: the /prompts body must be a plain object, not
    // FormData — preserves the #489 fix's intent.
    const bodyArg = mockApiPostData.mock.calls[0][1];
    expect(bodyArg).not.toBeInstanceOf(FormData);
  });

  // Save-first ordering — regression coverage for Bug 3
  // (see specs/drafts/post-roadmap-followups.md). Pre-fix, router.push ran
  // BEFORE the upload + POST, which (a) caused the browser native
  // "Leave this page?" dialog to fire on the (focus)→(dashboard)
  // route-group transition and (b) silently lost prompts on POST failure
  // because the user had already navigated away with no retry surface.
  it('navigates to /dashboard only AFTER /prompts POST succeeds', async () => {
    const { result } = renderHook(() => usePromptCreation());
    const testBlob = new Blob(['x'], { type: 'audio/webm' });

    // Stagger postData so we can observe ordering — if router.push runs
    // before postData resolves, this assertion catches the regression.
    let postSettled = false;
    mockApiPostData.mockImplementationOnce(async () => {
      // Simulate a real round-trip — push should still be deferred to
      // after this resolves.
      await new Promise((r) => setTimeout(r, 5));
      postSettled = true;
      return { promptId: 'prompt789' };
    });

    await act(async () => {
      result.current.actions.setAudioBlob(testBlob);
      result.current.actions.setTitle('Test Prompt');
    });

    await act(async () => {
      await result.current.actions.handleSubmitPrompt();
    });

    // postData ran first, push ran second.
    expect(postSettled).toBe(true);
    expect(mockRouterPush).toHaveBeenCalledWith('/dashboard');
    // And the relative order is enforced via mock invocation timestamps:
    // the first push call must come after the first postData call.
    expect(mockApiPostData.mock.invocationCallOrder[0])
      .toBeLessThan(mockRouterPush.mock.invocationCallOrder[0]);
  });

  it('does NOT navigate when the /prompts POST fails', async () => {
    const { result } = renderHook(() => usePromptCreation());
    const testBlob = new Blob(['x'], { type: 'audio/webm' });

    mockApiPostData.mockRejectedValueOnce(new Error('PDS down'));

    await act(async () => {
      result.current.actions.setAudioBlob(testBlob);
      result.current.actions.setTitle('Test Prompt');
    });

    await act(async () => {
      await result.current.actions.handleSubmitPrompt();
    });

    expect(mockRouterPush).not.toHaveBeenCalled();
    // Form state retains the audio + title so the user can retry without
    // re-recording — this is the recovery affordance Bug 3 was missing.
    expect(result.current.state.audioBlob).toBe(testBlob);
    expect(result.current.state.title).toBe('Test Prompt');
    expect(result.current.state.error).toBe('PDS down');
    expect(result.current.state.promptSubmitted).toBe(false);
  });

  // Stream 4 F3 — when the BFF is configured, create-prompt writes to the BFF
  // (→ Antiphony root post) instead of legacy core-api. The audio still uploads
  // via core-api; its URL is wrapped as the Antiphony embed's BlobRef.
  describe('BFF create path (NEXT_PUBLIC_VOXPOP_API_BASE_URL set)', () => {
    beforeEach(() => {
      process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL = 'https://vox-pop-api.example.com';
    });
    afterEach(() => {
      delete process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL;
    });

    it('POSTs the Antiphony create shape ({title, text, embed}) to the BFF, not core-api', async () => {
      const { result } = renderHook(() => usePromptCreation());
      const testBlob = new Blob(['test-audio'], { type: 'audio/webm' });

      await act(async () => {
        result.current.actions.setAudioBlob(testBlob);
        result.current.actions.setTitle('Test Prompt');
        result.current.actions.setDescription('A description');
      });

      await act(async () => {
        await result.current.actions.handleSubmitPrompt();
      });

      // Hits the BFF wrapper, not the legacy core-api `postData`.
      expect(mockVoxPopPostData).toHaveBeenCalledOnce();
      expect(mockApiPostData).not.toHaveBeenCalled();

      const [path, body] = mockVoxPopPostData.mock.calls[0];
      expect(path).toBe('/prompts');
      expect(body).toMatchObject({
        title: 'Test Prompt',
        text: 'A description',
        embed: {
          $type: 'dev.antiphony.embed.audio',
          audio: {
            $type: 'blob',
            ref: 'https://storage.googleapis.com/bucket/audio/user123/123.webm',
            mimeType: 'audio/webm',
            size: testBlob.size,
          },
        },
      });
      // The BFF create shape carries no `setAsGreeting` (deferred) and no
      // legacy `description`/`audioUrl` fields.
      expect(body).not.toHaveProperty('setAsGreeting');
      expect(body).not.toHaveProperty('audioUrl');
    });

    it('normalizes a codec-suffixed MIME type in the embed (audio/webm;codecs=opus → audio/webm)', async () => {
      const { result } = renderHook(() => usePromptCreation());
      // MediaRecorder commonly emits a codec-suffixed type; the embed's
      // BlobRef must carry the bare type the upload actually stored, or the
      // BFF/Antiphony schema's exact MIME match rejects it.
      const testBlob = new Blob(['x'], { type: 'audio/webm;codecs=opus' });

      await act(async () => {
        result.current.actions.setAudioBlob(testBlob);
        result.current.actions.setTitle('Test Prompt');
      });

      await act(async () => {
        await result.current.actions.handleSubmitPrompt();
      });

      const [, body] = mockVoxPopPostData.mock.calls[0];
      expect(body.embed.audio.mimeType).toBe('audio/webm');
    });

    it('navigates after the BFF create succeeds (using the returned postId)', async () => {
      const { result } = renderHook(() => usePromptCreation());
      const testBlob = new Blob(['x'], { type: 'audio/webm' });

      await act(async () => {
        result.current.actions.setAudioBlob(testBlob);
        result.current.actions.setTitle('Test Prompt');
      });

      await act(async () => {
        await result.current.actions.handleSubmitPrompt();
      });

      expect(mockRouterPush).toHaveBeenCalledWith('/dashboard');
      expect(result.current.state.newPromptId).toBe('antiphony-post-1');
    });
  });

  it('calls onNavigateAway (not router.push) after success when provided', async () => {
    const mockOnNavigateAway = vi.fn();
    const { result } = renderHook(() =>
      usePromptCreation({ onNavigateAway: mockOnNavigateAway }),
    );
    const testBlob = new Blob(['x'], { type: 'audio/webm' });

    await act(async () => {
      result.current.actions.setAudioBlob(testBlob);
      result.current.actions.setTitle('Test Prompt');
    });

    await act(async () => {
      await result.current.actions.handleSubmitPrompt();
    });

    expect(mockOnNavigateAway).toHaveBeenCalledOnce();
    expect(mockRouterPush).not.toHaveBeenCalled();
  });
});
