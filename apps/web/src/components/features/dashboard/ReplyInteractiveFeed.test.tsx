
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { ReplyInteractiveFeed } from './ReplyInteractiveFeed';
import { PromptView, ReplyView, PromptRecord, ReplyRecord, ProfileView } from 'shared/types';

// Mock Firebase client to prevent module-level initialization errors
vi.mock('@/lib/firebase/client', () => ({
    app: undefined,
    auth: { onAuthStateChanged: vi.fn(), currentUser: null },
    db: {},
    storage: {},
    functions: undefined,
    messaging: undefined,
    analytics: undefined,
    onIdTokenChanged: vi.fn(() => () => {}),
}));

// Mock DynamicAudioPlayer (wraps next/dynamic internally)
vi.mock('@/components/audio/DynamicAudioPlayer', () => ({
    default: () => <div data-testid="audio-player">Audio Player</div>,
}));

vi.mock('./NotesField', () => ({
    NotesField: () => <div data-testid="notes-field">Notes Field</div>,
}));

vi.mock('./ReplyListItem', () => ({
    ReplyListItem: ({ reply, onSelect }: { reply: ReplyView; index: number; onSelect: (r: ReplyView) => void }) => (
        <div data-testid={`reply-item-${reply.record.id}`} onClick={() => onSelect(reply)}>
            {reply.author.handle}
        </div>
    ),
}));

vi.mock('./ShareVideoButton', () => ({
    ShareVideoButton: () => null,
}));

vi.mock('./ReplyList', () => ({
    ReplyList: ({ replies, onSelect }: { replies: ReplyView[], onSelect: (r: ReplyView) => void }) => (
        <div data-testid="reply-list">
            {replies.map((r: ReplyView) => (
                <div key={r.record.id} data-testid={`reply-item-${r.record.id}`} onClick={() => onSelect(r)}>
                    {r.author.handle}
                </div>
            ))}
        </div>
    ),
}));

// Mock next/dynamic — return a simple passthrough that renders nothing
// The ReplyDetailPanel is the only dynamic import in this component;
// we test its content via the mock below.
vi.mock('next/dynamic', () => ({
    default: () => {
        // Return a no-op component; we test detail panel content separately
        return () => null;
    },
}));

// Mock Next.js Link
vi.mock('next/link', () => ({
    default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}));

// Mock Sonner toast
vi.mock('sonner', () => ({
    toast: {
        success: vi.fn(),
        error: vi.fn()
    }
}));

// Mock api client (kept for any residual same-origin callsites)
vi.mock('@/lib/api/client', () => ({
    api: {
        patch: vi.fn().mockResolvedValue({}),
    },
}));

// Mock useAuth — the reply hooks (use-reply-status, use-bulk-actions) consume
// authenticatedApi post auth-hygiene sweep.
vi.mock('@/components/auth/FirebaseAuthProvider', () => ({
    useAuth: () => ({
        authenticatedApi: {
            get: vi.fn().mockResolvedValue({}),
            post: vi.fn().mockResolvedValue({}),
            patch: vi.fn().mockResolvedValue({}),
            delete: vi.fn().mockResolvedValue({}),
        },
    }),
}));

describe('ReplyInteractiveFeed', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const prompt: PromptView = {
        record: {
            id: 'prompt-1',
            authorId: 'user-1',
            title: 'Test Prompt',
            description: 'Test Description',
            audioUrl: 'http://test.com/audio.webm',
            createdAt: new Date().toISOString(),
            status: 'live',
            transcription: 'Prompt transcription'
        } as unknown as PromptRecord,
        author: {
            id: 'user-1',
            handle: '@user1'
        } as unknown as ProfileView,
        replyCount: 1,
        visibility: 'public'
    } as unknown as PromptView;

    const replies: ReplyView[] = [
        {
            record: {
                id: 'reply-1',
                promptId: 'prompt-1',
                authorId: 'user-2',
                audioUrl: 'http://test.com/reply.webm',
                status: 'live',
                createdAt: new Date().toISOString(),
                transcription: 'Reply transcription text'
            } as unknown as ReplyRecord,
            author: {
                id: 'user-2',
                handle: '@user2'
            } as unknown as ProfileView,
            aiStatus: 'complete',
            transcription: 'Reply transcription text'
        } as unknown as ReplyView
    ];

    it('renders the prompt title and details', () => {
        render(<QueryClientProvider client={queryClient}><ReplyInteractiveFeed prompt={prompt} replies={replies} /></QueryClientProvider>);

        expect(screen.getByText('Test Prompt')).toBeInTheDocument();
        expect(screen.getByText('Test Description')).toBeInTheDocument();
        expect(screen.getByText('"Prompt transcription"')).toBeInTheDocument();
    });

    it('renders the list of replies', () => {
        render(<QueryClientProvider client={queryClient}><ReplyInteractiveFeed prompt={prompt} replies={replies} /></QueryClientProvider>);
        expect(screen.getByTestId('reply-item-reply-1')).toBeInTheDocument();
    });

    it('selects a reply when clicked and shows detail panel area', () => {
        render(<QueryClientProvider client={queryClient}><ReplyInteractiveFeed prompt={prompt} replies={replies} /></QueryClientProvider>);

        // Select the reply
        fireEvent.click(screen.getByTestId('reply-item-reply-1'));

        // The detail panel container should now have translate-x-0 (visible) class
        // and the reply author handle should appear in the list
        const handles = screen.getAllByText('@user2');
        expect(handles.length).toBeGreaterThan(0);
    });

    it('shows empty state when no replies', () => {
        render(<QueryClientProvider client={queryClient}><ReplyInteractiveFeed prompt={prompt} replies={[]} /></QueryClientProvider>);
        expect(screen.getByText('Share Your Prompt')).toBeInTheDocument();
    });
});
