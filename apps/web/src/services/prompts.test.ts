import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock server-only before importing anything else
vi.mock('server-only', () => { return {}; });

import { PromptService } from './prompts';

// Mock dependencies
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: vi.fn(),
}));

vi.mock('./hydration', () => ({
  hydrationService: {
    hydratePrompt: vi.fn(),
  }
}));

vi.mock('@/services/users', () => ({
  userService: {
    getUserDataByUid: vi.fn(),
    getUserRecordByUid: vi.fn(),
  }
}));

import { hydrationService } from './hydration';
import { userService } from '@/services/users';

describe('PromptService', () => {
  let promptService: PromptService;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockDb: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockCollection: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockQuery: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockDocs: any[];

  beforeEach(() => {
    mockDocs = [
      {
        id: 'prompt1',
        data: () => ({
          authorId: 'user1',
          title: 'Test Prompt 1',
          audioUrl: 'http://example.com/audio1.mp3',
          createdAt: { toDate: () => new Date() },
          status: 'live'
        })
      },
      {
        id: 'prompt2',
        data: () => ({
          authorId: 'user1',
          title: 'Test Prompt 2',
          audioUrl: 'http://example.com/audio2.mp3',
          createdAt: { toDate: () => new Date() },
          status: 'live'
        })
      }
    ];

    mockQuery = {
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      startAfter: vi.fn().mockReturnThis(),
      get: vi.fn().mockResolvedValue({
        docs: mockDocs
      })
    };

    mockCollection = {
      doc: vi.fn(),
      where: vi.fn().mockReturnThis(),
    };
    // Mock collection to return query builder
    mockCollection.where.mockReturnValue(mockQuery);

    mockDb = {
      collection: vi.fn().mockReturnValue(mockQuery), // Simplified for initial call
    };
    // Fix collection mock to handle specific collection names if needed,
    // but for now collection('prompts') returns mockQuery which is sufficient for simple tests.
    mockDb.collection.mockImplementation((name: string) => {
      if (name === 'prompts') return mockQuery;
      return { doc: vi.fn() };
    });

    promptService = new PromptService(mockDb);

    // Reset mocks
    vi.clearAllMocks();
    (hydrationService.hydratePrompt as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'hydrated' });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (userService.getUserDataByUid as any).mockResolvedValue({ id: 'user1', handle: 'user1' });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should fetch user profile once and pass it to hydratePrompt', async () => {
    const userId = 'user1';
    await promptService.getPromptsForUser(userId);

    // Verify user fetched once
    expect(userService.getUserDataByUid).toHaveBeenCalledTimes(1);
    expect(userService.getUserDataByUid).toHaveBeenCalledWith(userId);

    // Verify hydrationService.hydratePrompt called for each prompt with the author profile
    expect(hydrationService.hydratePrompt).toHaveBeenCalledTimes(2);
    expect(hydrationService.hydratePrompt).toHaveBeenCalledWith(
      expect.objectContaining({ authorId: 'user1' }),
      expect.objectContaining({ id: 'user1' })
    );
  });
});
