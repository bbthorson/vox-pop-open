import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { usePromptCreation } from './use-prompt-creation';

// Mock Next.js navigation
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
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
vi.mock('@/lib/api/upload-audio', () => ({
  uploadAudioViaCore: mockUploadAudioViaCore,
}));

// Stub the auth hook. `authenticatedApi.postData('/prompts', ...)` returns
// the unwrapped envelope's `data`; `authenticatedApi.raw` is passed through
// to `uploadAudioViaCore` (mocked above, so its identity is all that's
// asserted).
const mockApiPostData = vi.fn().mockResolvedValue({ promptId: 'prompt789' });
const mockApiRaw = vi.fn();
vi.mock('@/components/auth/FirebaseAuthProvider', () => ({
  useAuth: () => ({
    authenticatedApi: { postData: mockApiPostData, raw: mockApiRaw },
  }),
}));

describe('usePromptCreation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
});
