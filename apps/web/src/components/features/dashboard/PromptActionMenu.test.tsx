import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';
import type { PromptView, ProfileView } from 'shared/types/views';
import { PromptActionMenu } from './PromptActionMenu';

// PromptActionMenu doesn't call useAuth itself, but the imported
// ShareVideoDialog graph reaches authenticatedApi at module load on some
// branches. Mock defensively so tests don't try to hit Firebase.
vi.mock('@vox-pop/web-auth/lib/firebase/client', () => ({
    app: undefined,
    auth: { onAuthStateChanged: vi.fn(), currentUser: null },
    db: {},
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
    it('opens the shared share dialog with the public link and embed snippet', async () => {
        const user = userEvent.setup();
        render(<PromptActionMenu prompt={makePrompt()} />);
        await user.click(screen.getByLabelText('Share prompt'));

        expect(await screen.findByRole('dialog')).toBeDefined();
        // The link is a readonly input, not text — assert on its value so the
        // handle/id composition is actually covered.
        const url = screen.getByTestId('share-prompt-url');
        expect(url.getAttribute('value')).toContain('/@alice/p-1');
        expect(screen.getByText(/Embed on a website/)).toBeDefined();
        expect(screen.getByText(/Generate share video/)).toBeDefined();
    });

    it('hides the video option when audioUrl is empty', async () => {
        const user = userEvent.setup();
        render(<PromptActionMenu prompt={makePrompt({ audioUrl: '' })} />);
        await user.click(screen.getByLabelText('Share prompt'));

        expect(await screen.findByRole('dialog')).toBeDefined();
        expect(screen.getByText(/Embed on a website/)).toBeDefined();
        // Video share is the AI-generated artifact and can't exist without source audio.
        expect(screen.queryByText(/Generate share video/)).toBeNull();
    });
});
