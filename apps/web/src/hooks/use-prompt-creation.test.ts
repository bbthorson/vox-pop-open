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

// Stub the auth hook so `authenticatedApi.raw('/prompts', ...)` returns a
// successful Response. Without this, `useAuth()` returns the provider's
// stub context which throws `Not authenticated` and triggers stderr noise.
// The test's assertion is on the *audio upload* step (which fires before
// the API call), so the API itself just needs to not throw.
const mockApiRaw = vi.fn().mockResolvedValue({
  ok: true,
  json: vi.fn().mockResolvedValue({ success: true, data: { promptId: 'prompt789' } }),
});
vi.mock('@/components/auth/FirebaseAuthProvider', () => ({
  useAuth: () => ({
    authenticatedApi: { raw: mockApiRaw },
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
});
