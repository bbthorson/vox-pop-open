import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock server-only before importing anything else
vi.mock('server-only', () => { return {}; });

import { PromptService } from './prompts';
import { PromptDependencies } from './prompts-dependencies';
import type { CoreServices } from '@vox-pop/core/services/core-services';
import type { PromptDocument } from 'shared/types/storage';

// Hydration is referenced at module scope (not via CoreServices) — still mocked here.
vi.mock('./hydration', () => ({
  hydrationService: {
    hydratePrompt: vi.fn(),
  },
}));

import { hydrationService } from './hydration';

describe('PromptService', () => {
  let promptService: PromptService;
  let mockDeps: PromptDependencies;
  let mockServices: CoreServices;
  let getUserDataByUidMock: ReturnType<typeof vi.fn>;
  let fakeDocuments: PromptDocument[];

  beforeEach(() => {
    // Two fake PromptDocuments — shape matches what the repository would return
    // post-Zod-parse. Cast via `unknown` because we're not building the full
    // AppView shape; the service doesn't inspect most fields.
    fakeDocuments = [
      {
        id: 'prompt1',
        authorId: 'user1',
        title: 'Test Prompt 1',
        audioUrl: 'http://example.com/audio1.mp3',
        createdAt: new Date(),
        status: 'live',
      },
      {
        id: 'prompt2',
        authorId: 'user1',
        title: 'Test Prompt 2',
        audioUrl: 'http://example.com/audio2.mp3',
        createdAt: new Date(),
        status: 'live',
      },
    ] as unknown as PromptDocument[];

    mockDeps = {
      queryByAuthor: vi.fn().mockResolvedValue(fakeDocuments),
      queryByOrg: vi.fn().mockResolvedValue([]),
      getDocumentById: vi.fn(),
      getRecordById: vi.fn(),
      newPromptId: vi.fn().mockReturnValue('generated-id'),
      savePrompt: vi.fn().mockResolvedValue(undefined),
      updatePrompt: vi.fn().mockResolvedValue(undefined),
      newActivityId: vi.fn().mockReturnValue('generated-activity-id'),
      saveActivity: vi.fn().mockResolvedValue(undefined),
      now: vi.fn().mockReturnValue(new Date()),
    };

    getUserDataByUidMock = vi.fn().mockResolvedValue({ id: 'user1', handle: 'user1' });
    mockServices = {
      prompts: {
        getPromptsForUser: vi.fn(),
        getPromptsForOrgContext: vi.fn(),
      },
      users: {
        getUserData: vi.fn(),
        getUserDataByUid: getUserDataByUidMock,
        getUsersByIds: vi.fn(),
      },
      organizations: {
        getOrganizationBySlug: vi.fn(),
      },
      replies: {
        getRepliesForPrompts: vi.fn(),
      },
      rss: {
        parseFeed: vi.fn(),
      },
    };

    promptService = new PromptService(mockDeps, mockServices);

    vi.clearAllMocks();
    (hydrationService.hydratePrompt as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'hydrated' });
    // Re-wire resolved values after clearAllMocks stripped them above
    getUserDataByUidMock.mockResolvedValue({ id: 'user1', handle: 'user1' });
    (mockDeps.queryByAuthor as ReturnType<typeof vi.fn>).mockResolvedValue(fakeDocuments);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should fetch user profile once and pass it to hydratePrompt', async () => {
    const userId = 'user1';
    await promptService.getPromptsForUser(userId);

    // Verify user fetched once via the injected CoreServices
    expect(getUserDataByUidMock).toHaveBeenCalledTimes(1);
    expect(getUserDataByUidMock).toHaveBeenCalledWith(userId);

    // Verify hydrationService.hydratePrompt called for each prompt with the author profile
    expect(hydrationService.hydratePrompt).toHaveBeenCalledTimes(2);
    expect(hydrationService.hydratePrompt).toHaveBeenCalledWith(
      expect.objectContaining({ authorId: 'user1' }),
      expect.objectContaining({ id: 'user1' }),
    );
  });
});
