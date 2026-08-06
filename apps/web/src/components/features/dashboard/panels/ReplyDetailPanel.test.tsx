import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type { ReplyView } from 'shared/types/views';
import { ReplyDetailPanel } from './ReplyDetailPanel';

vi.mock('@vox-pop/web-auth/lib/firebase/client', () => ({
    app: undefined,
    auth: { onAuthStateChanged: vi.fn(), currentUser: null },
    db: {},
}));

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => ({ patchData: vi.fn() }),
}));

// The audio hero constructs a real Audio element via embed-ui's ListenDot (now
// reached through AudioDot), which jsdom can't play; this panel test is about
// the prompt-context line, not playback.
vi.mock('@vox-pop/embed-ui', () => ({
    AudioDot: () => <div data-testid="listen-dot" />,
    DOT_SIZE: { panel: '', editorial: '', editorialWide: '' },
}));

vi.mock('../NotesField', () => ({
    NotesField: () => <div data-testid="notes-field" />,
}));

function makeReply(): ReplyView {
    return {
        record: {
            id: 'r-1',
            promptId: 'p-42',
            authorId: 'u-2',
            status: 'live',
            audioUrl: 'https://cdn.example/a.mp3',
        },
        author: { handle: 'alice', displayName: 'Alice' },
        duration: 12,
    } as unknown as ReplyView;
}

// R9 — the list row's prompt pill only renders for accounts with 2+ prompts, so
// the detail pane was the one surface that never said what the reply answered.
describe('ReplyDetailPanel prompt context (R9)', () => {
    it('names the prompt and links to its detail pane', () => {
        render(
            <ReplyDetailPanel
                reply={makeReply()}
                onBack={vi.fn()}
                promptTitle="What scared you as a kid?"
            />,
        );

        const link = screen.getByRole('link', { name: 'What scared you as a kid?' });
        expect(link.getAttribute('href')).toBe('/?tab=prompts&promptId=p-42');
    });

    it('still links out when the prompt title is unresolved', () => {
        // A deep-linked reply can land on a prompt outside the caller's map.
        render(<ReplyDetailPanel reply={makeReply()} onBack={vi.fn()} />);

        const link = screen.getByRole('link', { name: 'Untitled prompt' });
        expect(link.getAttribute('href')).toBe('/?tab=prompts&promptId=p-42');
    });

    it('renders nothing to link to when no reply is selected', () => {
        render(<ReplyDetailPanel reply={null} onBack={vi.fn()} />);

        expect(screen.getByText('No Reply Selected')).toBeDefined();
        expect(screen.queryByText(/^Reply to/)).toBeNull();
    });
});
