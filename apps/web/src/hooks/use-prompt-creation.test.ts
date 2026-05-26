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

// Mock dependencies
vi.mock('@/lib/firebase/client', () => ({
  auth: {
    currentUser: { uid: 'user123' },
  },
}));

// Stub the auth hook so `authenticatedApi.postData('/prompts', ...)` returns
// the unwrapped envelope's `data` field. Without this, `useAuth()` returns
// the provider's stub context which throws `Not authenticated` and triggers
// stderr noise.
const mockApiPostData = vi.fn().mockResolvedValue({ promptId: 'prompt789' });
vi.mock('@/components/auth/FirebaseAuthProvider', () => ({
  useAuth: () => ({
    authenticatedApi: { postData: mockApiPostData },
  }),
}));

const mockUploadAudio = vi.fn().mockResolvedValue({ url: 'http://example.com/audio.webm', path: 'path/to/audio.webm' });
const mockGetPromptStoragePath = vi.fn().mockReturnValue('prompts/user123/id.webm');

vi.mock('@/lib/storage-client', () => ({
  uploadAudio: mockUploadAudio,
  getPromptStoragePath: mockGetPromptStoragePath,
}));

// Mock fetch
global.fetch = vi.fn().mockResolvedValue({
  ok: true,
  json: vi.fn().mockResolvedValue({ promptId: 'prompt789' }),
});

describe('usePromptCreation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should upload audio with correct MIME type (audio/webm)', async () => {
    const { result } = renderHook(() => usePromptCreation());

    // Setup state
    const testBlob = new Blob(['test-audio'], { type: 'audio/webm' });
    
    await act(async () => {
      result.current.actions.setAudioBlob(testBlob);
      result.current.actions.setTitle('Test Prompt');
    });

    await act(async () => {
      await result.current.actions.handleSubmitPrompt();
    });

    expect(mockUploadAudio).toHaveBeenCalledWith(
      testBlob,
      expect.any(String),
      expect.objectContaining({ contentType: 'audio/webm' })
    );
  });

  it('sends a JSON body (NOT FormData) to POST /prompts', async () => {
    // Regression test for the bug where the client sent multipart/form-data
    // while core-api only accepts JSON since PR #413 — every prompt create
    // returned 400 "Invalid JSON body". The fix switched the client to
    // `authenticatedApi.postData`, which JSON-stringifies its body.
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
        audioUrl: 'http://example.com/audio.webm',
        setAsGreeting: true,
      },
    );
    // Belt-and-suspenders: confirm the body argument is a plain object, not
    // FormData or any other shape — preserves the bug-fix's intent if someone
    // later adds extra `expect.objectContaining(...)` matchers above.
    const bodyArg = mockApiPostData.mock.calls[0][1];
    expect(bodyArg).not.toBeInstanceOf(FormData);
  });
});
