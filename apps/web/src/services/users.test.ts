import { vi, describe, it, expect, beforeEach } from 'vitest';
vi.mock('server-only', () => ({})); // Mock server-only before imports

import { userService } from './users';
import { promptService } from '@/services/prompts';

// Mock dependencies
vi.mock('@/services/prompts', () => ({
  promptService: {
    getPromptRecord: vi.fn(),
    createPrompt: vi.fn(),
  }
}));

vi.mock('@/lib/firebase/admin', () => {
  const mockDb = {
    collection: vi.fn(() => ({
      doc: vi.fn(() => ({
        get: vi.fn(() => Promise.resolve({ exists: false })),
        set: vi.fn(() => Promise.resolve()),
        collection: vi.fn(() => ({
          doc: vi.fn(() => ({
            get: vi.fn(() => Promise.resolve({ exists: false }))
          }))
        }))
      })),
      where: vi.fn(() => ({ limit: vi.fn(() => ({ get: vi.fn(() => Promise.resolve({ empty: true })) })) }))
    })),
    runTransaction: vi.fn(),
  };
  return {
    getAdminDb: () => mockDb,
    getAdminAuth: () => ({}),
  };
});


describe('UserService SIP Integration', () => {
  const uid = 'test-uid-sip';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('ensureUserExists should create General Inbox prompt if missing', async () => {
    // Mock user missing
    // Mock user missing

    // Mock getPromptRecord returning null (missing)
    vi.mocked(promptService.getPromptRecord).mockResolvedValue(null);

    // We need to access the db instance mocked inside users.ts, but users.ts creates its own instance via getAdminDb.
    // The mock above for getAdminDb handles it.

    await userService.ensureUserExists(uid);

    expect(promptService.getPromptRecord).toHaveBeenCalledWith(`inbox_${uid}`);
    expect(promptService.createPrompt).toHaveBeenCalledWith(expect.objectContaining({
      id: `inbox_${uid}`,
      title: 'General Inbox',
      status: 'archived',
      authorId: uid
    }));
  });

  it('ensureUserExists should NOT create General Inbox prompt if already exists', async () => {
    // Mock user missing
    // Mock user missing

    // Mock getPromptRecord returning existing record
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(promptService.getPromptRecord).mockResolvedValue({ id: `inbox_${uid}` } as any);

    await userService.ensureUserExists(uid);

    expect(promptService.getPromptRecord).toHaveBeenCalledWith(`inbox_${uid}`);
    expect(promptService.createPrompt).not.toHaveBeenCalled();
  });
});
