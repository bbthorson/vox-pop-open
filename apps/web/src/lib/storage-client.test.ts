import { describe, it, expect, vi } from 'vitest';
import { getPromptStoragePath, getReplyStoragePath } from './storage-client';

vi.mock('@/lib/firebase/client', () => ({
  auth: {},
  storage: {},
}));

// Mock crypto.randomUUID for consistent test results if needed, 
// but checking for extension is enough.

describe('storage-client', () => {
  describe('getPromptStoragePath', () => {
    it('should return a path ending in .webm', () => {
      const userId = 'user123';
      const path = getPromptStoragePath(userId);
      expect(path).toMatch(/^prompts\/user123\/.*\.webm$/);
    });
  });

  describe('getReplyStoragePath', () => {
    it('should return a path ending in .webm', () => {
      const promptId = 'prompt456';
      const userId = 'user123';
      const path = getReplyStoragePath(promptId, userId);
      expect(path).toMatch(/^replies\/prompt456\/user123_.*\.webm$/);
    });
  });
});
