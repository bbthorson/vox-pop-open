// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock server-only to avoid "Client Component" error in tests
vi.mock('server-only', () => { return {}; });

import { ensureMasterAccount } from './master-account';
import { getAdminAuth } from '@/lib/firebase/admin';

// Mock dependencies
vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: vi.fn(),
}));

// Mock env
vi.mock('@/env', () => ({
  env: {
    FIREBASE_MASTER_ACCOUNT_UID: 'test-master-uid'
  }
}));

describe('ensureMasterAccount', () => {
  const mockAuth = {
    getUser: vi.fn(),
    createUser: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAdminAuth).mockReturnValue(mockAuth as unknown as ReturnType<typeof getAdminAuth>);
  });

  it('should return UID if user exists', async () => {
    mockAuth.getUser.mockResolvedValue({ uid: 'test-master-uid' });
    const uid = await ensureMasterAccount();
    expect(uid).toBe('test-master-uid');
    expect(mockAuth.createUser).not.toHaveBeenCalled();
  });

  it('should create user if not found', async () => {
    mockAuth.getUser.mockRejectedValue({ code: 'auth/user-not-found' });
    mockAuth.createUser.mockResolvedValue({ uid: 'test-master-uid' });

    const uid = await ensureMasterAccount();
    expect(uid).toBe('test-master-uid');
    expect(mockAuth.createUser).toHaveBeenCalledWith(expect.objectContaining({
      uid: 'test-master-uid'
    }));
  });
});
