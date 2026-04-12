import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { PublicPrompt } from './PublicPrompt';
import { ProfileView, PromptView } from 'shared/types';

// Mock Next.js navigation
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}));

// Mock the auth context provider to be a passthrough
vi.mock('./TwoDotsAuthContext', () => ({
  TwoDotsAuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useTwoDotsAuth: () => ({
    authGate: { isActive: false, handlers: null },
    requestAuth: vi.fn(),
    dismissAuth: vi.fn(),
  }),
}));

// Mock sub-components so the test focuses on PublicPrompt's composition logic
vi.mock('./TwoDotsLayout', () => ({
  TwoDotsLayout: ({ title, description, listenContent, replyContent }: {
    title: string;
    description?: string;
    listenContent: React.ReactNode;
    replyContent: React.ReactNode;
  }) => (
    <div data-testid="two-dots-layout" data-title={title} data-description={description}>
      <div data-testid="listen-content">{listenContent}</div>
      <div data-testid="reply-content">{replyContent}</div>
    </div>
  ),
}));

vi.mock('./ListenDot', () => ({
  ListenDot: ({ audioUrl }: { audioUrl: string }) => (
    <div data-testid="listen-dot" data-audio-url={audioUrl} />
  ),
}));

vi.mock('./ReplyDot', () => ({
  ReplyDot: ({ promptId, hostName }: { promptId: string; hostName?: string }) => (
    <div data-testid="reply-dot" data-prompt-id={promptId} data-host-name={hostName} />
  ),
}));

const mockUser: ProfileView = {
  id: 'user-1',
  handle: 'testuser',
  displayName: 'Test User',
  bio: 'Test bio',
  avatarUrl: '',
  createdAt: new Date(),
  unreadReplyCount: 0,
  newReplierCount: 0,
};

const mockPrompt: PromptView = {
  record: {
    id: 'prompt-1',
    title: 'Test Prompt',
    description: 'Test Description',
    audioUrl: 'https://test.com/audio.mp3',
    createdAt: new Date(),
    authorId: 'user-1',
    status: 'live',
  },
  author: mockUser,
  replyCount: 0,
  likeCount: 0,
  visibility: 'public',
};

describe('PublicPrompt', () => {
  it('renders JSON-LD structured data with correct prompt and user info', () => {
    const { container } = render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
    const script = container.querySelector('script[type="application/ld+json"]');
    expect(script).toBeDefined();
    const jsonLd = JSON.parse(script!.textContent!);
    expect(jsonLd['@context']).toBe('https://schema.org');
    expect(jsonLd['@type']).toBe('Question');
    expect(jsonLd.name).toBe('Test Prompt');
    expect(jsonLd.text).toBe('Test Description');
    expect(jsonLd.author.name).toBe('Test User');
    expect(jsonLd.author.url).toContain('/@testuser');
  });

  it('passes title and description to TwoDotsLayout', () => {
    render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
    const layout = screen.getByTestId('two-dots-layout');
    expect(layout.getAttribute('data-title')).toBe('Test Prompt');
    expect(layout.getAttribute('data-description')).toBe('Test Description');
  });

  it('renders ListenDot when audioUrl exists', () => {
    render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
    const listenDot = screen.getByTestId('listen-dot');
    expect(listenDot.getAttribute('data-audio-url')).toBe('https://test.com/audio.mp3');
  });

  it('renders text-only fallback when audioUrl is missing', () => {
    const noAudioPrompt: PromptView = {
      ...mockPrompt,
      record: { ...mockPrompt.record, audioUrl: '' },
    };
    render(<PublicPrompt user={mockUser} prompt={noAudioPrompt} />);
    expect(screen.queryByTestId('listen-dot')).toBeNull();
    expect(screen.getByText('Text-only prompt')).toBeDefined();
  });

  it('renders ReplyDot with the promptId and hostName', () => {
    render(<PublicPrompt user={mockUser} prompt={mockPrompt} />);
    const replyDot = screen.getByTestId('reply-dot');
    expect(replyDot.getAttribute('data-prompt-id')).toBe('prompt-1');
    expect(replyDot.getAttribute('data-host-name')).toBe('Test User');
  });

  it('uses handle as fallback when displayName is empty', () => {
    const noDisplayNameUser: ProfileView = { ...mockUser, displayName: '' };
    const prompt: PromptView = { ...mockPrompt, author: noDisplayNameUser };
    const { container } = render(<PublicPrompt user={noDisplayNameUser} prompt={prompt} />);

    // JSON-LD should fall back to handle
    const script = container.querySelector('script[type="application/ld+json"]');
    const jsonLd = JSON.parse(script!.textContent!);
    expect(jsonLd.author.name).toBe('testuser');

    // ReplyDot should receive handle as hostName fallback
    const replyDot = screen.getByTestId('reply-dot');
    expect(replyDot.getAttribute('data-host-name')).toBe('testuser');
  });
});
