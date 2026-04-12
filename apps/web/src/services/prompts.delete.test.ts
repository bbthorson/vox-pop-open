import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock server-only before importing anything else
vi.mock('server-only', () => { return {}; });

import { PromptService } from './prompts';

// Mock dependencies
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: vi.fn(),
  getAdminAuth: vi.fn(),
}));

vi.mock('@/services/users', () => ({
  userService: {
    getUserDataByUid: vi.fn().mockResolvedValue({ id: 'user1', handle: 'user1' }),
  }
}));

// Mock hydration service
vi.mock('./hydration', () => ({
  hydrationService: {
    hydratePrompt: vi.fn().mockResolvedValue({ id: 'hydrated-prompt' }),
  }
}));

describe('PromptService.deletePrompt', () => {
  let promptService: PromptService;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockDb: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockCollection: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockQuery: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockDoc: any;

  beforeEach(() => {
    mockDoc = {
      update: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    };

    mockQuery = {
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      startAfter: vi.fn().mockReturnThis(),
      get: vi.fn().mockResolvedValue({ docs: [] }),
    };

    mockCollection = {
      doc: vi.fn().mockReturnValue(mockDoc),
      where: vi.fn().mockReturnValue(mockQuery),
    };

    mockDb = {
      collection: vi.fn().mockImplementation((name: string) => {
        if (name === 'prompts') return mockCollection;
        return { doc: vi.fn() };
      }),
    };

    promptService = new PromptService(mockDb);
  });

  it('should soft delete a prompt document (update status to deleted)', async () => {
    const promptId = 'prompt-to-delete';

    await promptService.deletePrompt(promptId);

    expect(mockDb.collection).toHaveBeenCalledWith('prompts');
    expect(mockCollection.doc).toHaveBeenCalledWith(promptId);
    expect(mockDoc.update).toHaveBeenCalledWith({ status: 'deleted' });
    expect(mockDoc.delete).not.toHaveBeenCalled();
  });

  it('should exclude deleted prompts when fetching user prompts', async () => {
    const userId = 'user1';


    await promptService.getPromptsForUser(userId);

    // Verify query construction
    expect(mockDb.collection).toHaveBeenCalledWith('prompts');
    expect(mockCollection.where).toHaveBeenCalledWith('authorId', '==', userId);
    expect(mockQuery.where).toHaveBeenCalledWith('status', 'in', ['live', 'archived']);
  });
});
