import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { RecentPromptsListClient } from './RecentPromptsListClient';
import { PromptView, ProfileView } from 'shared/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DashboardSearchProvider } from '@/contexts/DashboardSearchContext';

// Mock Firebase
vi.mock('@/lib/firebase/client', () => ({
  db: {},
  onSnapshot: vi.fn(() => vi.fn()),
  collection: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
}));

const mockPrompts: PromptView[] = [
  {
    record: {
      id: 'prompt-1',
      title: 'Prompt One',
      status: 'live',
      createdAt: new Date(),
      authorId: 'user-1',
      audioUrl: '',
    },
    author: { id: 'user-1' } as unknown as ProfileView,
    replyCount: 5,
    likeCount: 0,
    visibility: 'public',
  }
];

// Mock useAuth
vi.mock('@/components/auth/FirebaseAuthProvider', () => ({
  useAuth: () => ({ user: { uid: 'user-1' }, loading: false }),
}));

function Wrapper({ children }: { children: React.ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={queryClient}>
      <DashboardSearchProvider value={{ searchQuery: '', setSearchQuery: () => {} }}>
        {children}
      </DashboardSearchProvider>
    </QueryClientProvider>
  );
}

describe('RecentPromptsListClient', () => {
  it('renders with standardized data-testids', () => {
    render(
      <RecentPromptsListClient
        userId="user-1"
        initialPrompts={mockPrompts}
      />,
      { wrapper: Wrapper }
    );

    expect(screen.getByTestId('prompt-list-container')).toBeDefined();
    expect(screen.getByTestId('prompt-item-prompt-1')).toBeDefined();
    expect(screen.getByTestId('prompt-item-title-prompt-1')).toBeDefined();
  });
});
