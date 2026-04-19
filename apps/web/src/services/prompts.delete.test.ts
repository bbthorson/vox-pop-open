import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock server-only before importing anything else
vi.mock('server-only', () => { return {}; });

import { PromptService } from './prompts';
import { PromptDependencies } from './prompts-dependencies';
import type { CoreServices } from '@vox-pop/core/services/core-services';

describe('PromptService.deletePrompt', () => {
  let promptService: PromptService;
  let mockDeps: PromptDependencies;

  beforeEach(() => {
    mockDeps = {
      queryByAuthor: vi.fn().mockResolvedValue([]),
      queryByOrg: vi.fn().mockResolvedValue([]),
      getDocumentById: vi.fn(),
      getRecordById: vi.fn(),
      getRecordsByIds: vi.fn().mockImplementation(async (ids: string[]) => ids.map(() => null)),
      newPromptId: vi.fn().mockReturnValue('new-id'),
      savePrompt: vi.fn().mockResolvedValue(undefined),
      updatePrompt: vi.fn().mockResolvedValue(undefined),
      newActivityId: vi.fn().mockReturnValue('new-activity-id'),
      saveActivity: vi.fn().mockResolvedValue(undefined),
      now: vi.fn().mockReturnValue(new Date()),
    };

    // Minimal CoreServices mock — only fields PromptService exercises in this
    // test's two paths (deletePrompt + getPromptsForUser).
    const mockServices = {
      users: {
        getUserDataByUid: vi.fn().mockResolvedValue({ id: 'user1', handle: 'user1' }),
      },
      hydration: {
        hydratePrompt: vi.fn().mockResolvedValue({ id: 'hydrated-prompt' }),
      },
    } as unknown as CoreServices;

    promptService = new PromptService(mockDeps, mockServices);
  });

  it('should soft delete a prompt (update status to deleted)', async () => {
    const promptId = 'prompt-to-delete';

    await promptService.deletePrompt(promptId);

    expect(mockDeps.updatePrompt).toHaveBeenCalledWith(promptId, { status: 'deleted' });
  });

  it('should request non-deleted prompts when fetching user prompts', async () => {
    const userId = 'user1';

    await promptService.getPromptsForUser(userId);

    // Service delegates the status filter to the dependency via options; we
    // assert the contract rather than the Firestore-level query shape.
    expect(mockDeps.queryByAuthor).toHaveBeenCalledWith(
      userId,
      expect.objectContaining({ status: 'live-or-archived' }),
    );
  });
});
