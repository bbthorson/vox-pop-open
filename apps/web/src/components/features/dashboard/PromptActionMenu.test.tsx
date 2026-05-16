import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';
import type { PromptView, ProfileView } from 'shared/types';
import { PromptActionMenu } from './PromptActionMenu';

// PromptActionMenu doesn't call useAuth itself, but the imported
// ShareVideoDialog graph reaches authenticatedApi at module load on some
// branches. Mock defensively so tests don't try to hit Firebase.
vi.mock('@/lib/firebase/client', () => ({
    app: undefined,
    auth: { onAuthStateChanged: vi.fn(), currentUser: null },
    db: {},
}));

vi.mock('@/components/auth/FirebaseAuthProvider', () => ({
    useAuth: () => ({ user: { uid: 'u' }, authenticatedApi: { get: vi.fn(), post: vi.fn(), patch: vi.fn() }, loading: false }),
}));

function makePrompt(overrides?: { audioUrl?: string; title?: string }): PromptView {
    return {
        record: {
            id: 'p-1',
            authorId: 'u-1',
            title: overrides?.title ?? 'Hello',
            status: 'live',
            createdAt: new Date(),
            audioUrl: overrides?.audioUrl ?? 'https://example.com/a.mp3',
        },
        author: { id: 'u-1', handle: 'alice' } as unknown as ProfileView,
        replyCount: 0,
        likeCount: 0,
        visibility: 'public',
    } as unknown as PromptView;
}

describe('PromptActionMenu', () => {
    it('shows Copy Link / Embed Code / Share Video when the prompt has audio', async () => {
        const user = userEvent.setup();
        render(<PromptActionMenu prompt={makePrompt()} />);
        await user.click(screen.getByLabelText('Share prompt'));

        expect(await screen.findByText('Copy Link')).toBeDefined();
        expect(screen.getByText('Embed Code')).toBeDefined();
        expect(screen.getByText('Share Video')).toBeDefined();
    });

    it('hides Share Video when audioUrl is empty', async () => {
        const user = userEvent.setup();
        render(<PromptActionMenu prompt={makePrompt({ audioUrl: '' })} />);
        await user.click(screen.getByLabelText('Share prompt'));

        expect(await screen.findByText('Copy Link')).toBeDefined();
        expect(screen.getByText('Embed Code')).toBeDefined();
        // Video share is the AI-generated artifact and can't exist without source audio.
        expect(screen.queryByText('Share Video')).toBeNull();
    });
});
