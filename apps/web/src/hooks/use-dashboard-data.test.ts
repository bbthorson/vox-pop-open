import { renderHook } from '@testing-library/react';
import { useDashboardData } from './use-dashboard-data';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';

// Mock react-query
vi.mock('@tanstack/react-query', () => ({
  useInfiniteQuery: vi.fn(),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(),
}));

// Mock useAuth — this hook needs authenticatedApi from context.
vi.mock('@/components/auth/FirebaseAuthProvider', () => ({
  useAuth: () => ({
    authenticatedApi: {
      get: vi.fn(),
      post: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  }),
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
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
    vi.mocked(useQuery).mockReturnValue({
      data: [],
      isLoading: false,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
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
