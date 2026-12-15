import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { usePromptCreation } from './use-prompt-creation';
import { ApiError } from '@vox-pop/bff-client/client';
import { TIER_REQUIRED } from 'shared/types/features';
import { toast } from 'sonner';

/**
 * Create-prompt, post-Stream-4-F7-H: there is exactly ONE backend. The
 * `isVoxPopBffConfigured()` gate that used to pick between the BFF and core-api
 * is gone with core-api itself, so these tests cover a single path — upload the
 * bytes, embed the ref Antiphony gave back, POST, and only then navigate.
 */

// Hoist a stable `push` so the save-first ordering invariants are assertable
// (push must NOT run on POST failure, and must run AFTER postData on success).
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

// The uploader returns Antiphony's OWN blob ref (a CID `$link`), which the hook
// embeds verbatim. This is the shape the whole stream exists to get right: a URL
// string here is what Antiphony rejects with `Expected object, received string`
// at `embed.audio.ref`.
const mockBlobRef = {
  $type: 'blob' as const,
  ref: { $link: 'bafyreiaudio123' },
  mimeType: 'audio/webm',
  size: 10,
};
const mockUploadAudioViaBff = vi.fn().mockResolvedValue(mockBlobRef);
vi.mock('@vox-pop/bff-client/upload-audio', () => ({
  uploadAudioViaBff: mockUploadAudioViaBff,
}));

const mockApiPostData = vi.fn().mockResolvedValue({ postId: 'antiphony-post-1' });
const mockApiRaw = vi.fn();
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({
    postData: mockApiPostData,
    raw: mockApiRaw,
  }),
}));

async function submit(result: { current: ReturnType<typeof usePromptCreation> }, blob: Blob) {
  await act(async () => {
    result.current.actions.setAudioBlob(blob);
    result.current.actions.setTitle('Test Prompt');
    result.current.actions.setDescription('A description');
  });
  await act(async () => {
    await result.current.actions.handleSubmitPrompt();
  });
}

describe('usePromptCreation', () => {
  beforeEach(() => {
    mockUploadAudioViaBff.mockResolvedValue(mockBlobRef);
    mockApiPostData.mockResolvedValue({ postId: 'antiphony-post-1' });
  });

  it('uploads the bytes through the BFF, passing the authenticated raw transport', async () => {
    const { result } = renderHook(() => usePromptCreation());
    const testBlob = new Blob(['test-audio'], { type: 'audio/webm' });

    await submit(result, testBlob);

    expect(mockUploadAudioViaBff).toHaveBeenCalledWith(testBlob, mockApiRaw, 'prompt.webm');
  });

  it('sends processing.denoise only when the toggle is on', async () => {
    const { result } = renderHook(() => usePromptCreation());

    await submit(result, new Blob(['x'], { type: 'audio/webm' }));
    expect(mockApiPostData.mock.calls[0][1]).not.toHaveProperty('processing');

    const second = renderHook(() => usePromptCreation()).result;
    await act(async () => {
      second.current.actions.setDenoise(true);
    });
    await submit(second, new Blob(['x'], { type: 'audio/webm' }));
    expect(mockApiPostData.mock.calls[1][1]).toMatchObject({ processing: { denoise: true } });
  });

  it('publishes listed by default, and unlisted in the create itself when the box is unticked', async () => {
    const { result } = renderHook(() => usePromptCreation());
    expect(result.current.state.listed).toBe(true);

    await submit(result, new Blob(['x'], { type: 'audio/webm' }));
    expect(mockApiPostData.mock.calls[0][1]).not.toHaveProperty('visibility');

    mockApiPostData.mockResolvedValueOnce({ postId: 'antiphony-post-2', visibility: 'unlisted' });
    const second = renderHook(() => usePromptCreation()).result;
    await act(async () => {
      second.current.actions.setListed(false);
    });
    await submit(second, new Blob(['x'], { type: 'audio/webm' }));
    expect(mockApiPostData.mock.calls[1][1]).toMatchObject({ visibility: 'unlisted' });
  });

  it('posts as an org unlisted when the box is unticked for it', async () => {
    const { result } = renderHook(() => usePromptCreation());
    await act(async () => {
      result.current.actions.setOrgId('org-1');
    });
    await act(async () => {
      result.current.actions.setListed(false);
    });

    await submit(result, new Blob(['x'], { type: 'audio/webm' }));

    expect(mockApiPostData.mock.calls[0][1]).toMatchObject({ orgId: 'org-1', visibility: 'unlisted' });
  });

  it('posts as an org listed: switching context resets the box', async () => {
    const { result } = renderHook(() => usePromptCreation());
    await act(async () => {
      result.current.actions.setListed(false);
      result.current.actions.setOrgId('org-1');
    });

    await submit(result, new Blob(['x'], { type: 'audio/webm' }));

    const body = mockApiPostData.mock.calls[0][1];
    expect(body).toMatchObject({ orgId: 'org-1' });
    expect(body).not.toHaveProperty('visibility');
  });

  it('warns, without failing the publish, when the BFF could not unlist it', async () => {
    const warning = vi.spyOn(toast, 'warning');
    mockApiPostData.mockResolvedValueOnce({ postId: 'antiphony-post-3', visibility: 'public' });
    const { result } = renderHook(() => usePromptCreation());
    await act(async () => {
      result.current.actions.setListed(false);
    });

    await submit(result, new Blob(['x'], { type: 'audio/webm' }));

    expect(warning).toHaveBeenCalledWith(expect.stringContaining('it is on your profile'), expect.anything());
    expect(result.current.state.promptSubmitted).toBe(true);
  });

  it('turns a TIER_REQUIRED refusal into the upsell state, not an error, and keeps the recording', async () => {
    mockApiPostData.mockRejectedValueOnce(
      new ApiError(403, 'Noise removal is a Creator Pro feature.', {
        code: TIER_REQUIRED,
        feature: 'audio.voice-isolation',
      }),
    );
    const { result } = renderHook(() => usePromptCreation());
    await act(async () => {
      result.current.actions.setDenoise(true);
    });
    const blob = new Blob(['x'], { type: 'audio/webm' });

    await submit(result, blob);

    expect(result.current.state.denoiseRefused).toBe(true);
    expect(result.current.state.denoise).toBe(false);
    expect(result.current.state.error).toBeNull();
    expect(result.current.state.isLoading).toBe(false);
    expect(result.current.state.audioBlob).toBe(blob);
    expect(mockRouterPush).not.toHaveBeenCalled();
  });

  it('POSTs the Antiphony create shape ({title, text, embed}) with the ref Antiphony returned', async () => {
    const { result } = renderHook(() => usePromptCreation());

    await submit(result, new Blob(['x'], { type: 'audio/webm' }));

    const [path, body] = mockApiPostData.mock.calls[0];
    expect(path).toBe('/prompts');
    expect(body).toMatchObject({
      title: 'Test Prompt',
      text: 'A description',
      embed: { $type: 'dev.antiphony.embed.audio', audio: mockBlobRef },
    });
    // No legacy fields: `audioUrl` (a storage URL Antiphony can't use) and
    // `description` are gone, and `setAsGreeting` has no BFF field yet.
    expect(body).not.toHaveProperty('audioUrl');
    expect(body).not.toHaveProperty('description');
    expect(body).not.toHaveProperty('setAsGreeting');
    // The metadata POST is JSON, never FormData — the binary is a separate
    // multipart call to /audio/upload (regression guard for #489).
    expect(body).not.toBeInstanceOf(FormData);
  });

  // Save-first ordering — regression coverage for Bug 3 (see
  // specs/drafts/post-roadmap-followups.md). Pre-fix, router.push ran BEFORE the
  // upload + POST, which fired the browser's native "Leave this page?" dialog on
  // the route-group transition AND silently lost prompts on a failed POST,
  // because the user had already navigated away from their only retry surface.
  it('navigates only AFTER the POST succeeds, keying off the returned postId', async () => {
    const { result } = renderHook(() => usePromptCreation());

    let postSettled = false;
    mockApiPostData.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 5));
      postSettled = true;
      return { postId: 'antiphony-post-1' };
    });

    await submit(result, new Blob(['x'], { type: 'audio/webm' }));

    expect(postSettled).toBe(true);
    // Destination is the new prompt's own detail pane with the distribute step
    // requested (`share=1`) — NOT the legacy `/dashboard` path, which redirects
    // to `/` and lands on the Replies tab (tech-debt #4b step 3, archived to
    // docs/archive/tech-debt-resolved-2026H1.md).
    expect(mockRouterPush).toHaveBeenCalledWith(
      '/?tab=prompts&promptId=antiphony-post-1&share=1',
    );
    expect(mockApiPostData.mock.invocationCallOrder[0]).toBeLessThan(
      mockRouterPush.mock.invocationCallOrder[0],
    );
    expect(result.current.state.newPromptId).toBe('antiphony-post-1');
  });

  it('does NOT navigate when the POST fails, and keeps the recording for a retry', async () => {
    const { result } = renderHook(() => usePromptCreation());
    const testBlob = new Blob(['x'], { type: 'audio/webm' });

    mockApiPostData.mockRejectedValueOnce(new Error('PDS down'));

    await submit(result, testBlob);

    expect(mockRouterPush).not.toHaveBeenCalled();
    // The audio + title survive in form state so the user can retry without
    // re-recording — the recovery affordance Bug 3 was missing.
    expect(result.current.state.audioBlob).toBe(testBlob);
    expect(result.current.state.title).toBe('Test Prompt');
    expect(result.current.state.error).toBe('PDS down');
    expect(result.current.state.promptSubmitted).toBe(false);
  });

  it('surfaces a missing postId as an error rather than navigating nowhere', async () => {
    const { result } = renderHook(() => usePromptCreation());
    mockApiPostData.mockResolvedValueOnce({});

    await submit(result, new Blob(['x'], { type: 'audio/webm' }));

    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(result.current.state.promptSubmitted).toBe(false);
  });

  it('calls onNavigateAway (not router.push) after success when provided', async () => {
    const mockOnNavigateAway = vi.fn();
    const { result } = renderHook(() =>
      usePromptCreation({ onNavigateAway: mockOnNavigateAway }),
    );

    await submit(result, new Blob(['x'], { type: 'audio/webm' }));

    expect(mockOnNavigateAway).toHaveBeenCalledOnce();
    expect(mockRouterPush).not.toHaveBeenCalled();
  });
});
