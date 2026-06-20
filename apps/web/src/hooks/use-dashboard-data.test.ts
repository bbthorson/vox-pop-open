import { renderHook } from '@testing-library/react';
import { useDashboardData } from './use-dashboard-data';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { type UseInfiniteQueryResult, type UseQueryResult, useInfiniteQuery, useQuery } from '@tanstack/react-query';

// Mock react-query
vi.mock('@tanstack/react-query', () => ({
  useInfiniteQuery: vi.fn(),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(),
}));

// The hook gets its client from `useAuthenticatedApi()` (Phase C). React
// Query is fully mocked below, so the client is never actually invoked —
// this just satisfies the hook's render-time call.
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({
    get: vi.fn(),
    getData: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  }),
}));

// The hooks now run through `useAuthedQuery`/`useAuthedInfiniteQuery`, which
// gate `enabled` on auth-readiness. Sign the viewer in so the gate is open and
// the `enabled` assertions below reflect the caller's own condition.
vi.mock('@vox-pop/web-auth/components/auth/auth-adapter-scope', () => ({
  useAuthState: () => ({ status: 'signed-in' }),
}));

describe('useDashboardData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useInfiniteQuery).mockReturnValue({
      data: {
        pages: [{
          items: [{
            record: { id: 'p1', title: 'Prompt 1', authorId: 'u1', audioUrl: '', createdAt: new Date(), status: 'live' },
            author: { id: 'u1', handle: 'user1' },
            replyCount: 0,
            likeCount: 0,
            visibility: 'public'
          }],
          nextCursor: null,
        }]
      },
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isFetchingNextPage: false,
      isLoading: false,
    } as unknown as UseInfiniteQueryResult);
    vi.mocked(useQuery).mockReturnValue({
      data: [],
      isLoading: false,
    } as unknown as UseQueryResult);
  });

  it('should fetch prompts with search query', () => {
    renderHook(() => useDashboardData({ searchQuery: 'test' }));

    expect(useInfiniteQuery).toHaveBeenCalledWith(expect.objectContaining({
      queryKey: ['prompts', 'test'],
    }));
  });

  it('should fetch replies when activePromptId is provided', () => {
    renderHook(() => useDashboardData({ activePromptId: 'p1' }));

    expect(useQuery).toHaveBeenCalledWith(expect.objectContaining({
      queryKey: ['replies', 'p1', false],
      enabled: true,
    }));
  });

  it('should not fetch replies when activePromptId is null', () => {
    renderHook(() => useDashboardData({ activePromptId: null }));

    expect(useQuery).toHaveBeenCalledWith(expect.objectContaining({
      queryKey: ['replies', null, false],
      enabled: false,
    }));
  });
});
