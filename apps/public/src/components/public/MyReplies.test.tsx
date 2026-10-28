import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MyReplies } from './MyReplies';

/**
 * The listener's account page: signed out it asks for the phone sign-in;
 * signed in it lists their replies and deletes one only after a confirm.
 */

const auth = vi.hoisted(() => ({ state: { status: 'signed-out' } as { status: string } }));
vi.mock('@vox-pop/web-auth/components/auth/auth-adapter-scope', () => ({
    useAuthState: () => auth.state,
}));

const api = vi.hoisted(() => ({ getData: vi.fn(), deleteData: vi.fn() }));
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => api,
}));

// The real providers mount the HTTP OTP adapter; the hooks above are already stubbed.
vi.mock('@/components/layout/AuthenticatedProviders', () => ({
    default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('./AuthGate', () => ({ AuthGate: () => <div data-testid="auth-gate" /> }));

const REPLY = {
    postId: 'r1',
    promptId: 'p1',
    createdAt: '2026-10-01T10:00:00.000Z',
    durationMs: 65_000,
    audioUrl: 'https://api.antiphony.dev/api/v1/audio?x=1',
};

beforeEach(() => {
    auth.state = { status: 'signed-in' };
    api.getData.mockResolvedValue({ items: [REPLY], nextCursor: null });
    api.deleteData.mockResolvedValue({ replyId: 'r1', status: 'deleted' });
});

describe('MyReplies', () => {
    it('asks a signed-out visitor to sign in, and fetches nothing', () => {
        auth.state = { status: 'signed-out' };
        render(<MyReplies />);

        expect(screen.getByTestId('auth-gate')).toBeTruthy();
        expect(api.getData).not.toHaveBeenCalled();
    });

    it("lists the listener's replies", async () => {
        render(<MyReplies />);

        expect(await screen.findByText(/1:05/)).toBeTruthy();
        expect(api.getData).toHaveBeenCalledWith('/replies/mine');
    });

    it('deletes a reply only after the confirm, then drops it from the list', async () => {
        render(<MyReplies />);
        fireEvent.click(await screen.findByRole('button', { name: /delete/i }));
        expect(api.deleteData).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Delete reply' }));

        await waitFor(() => expect(api.deleteData).toHaveBeenCalledWith('/replies/r1'));
        await waitFor(() => expect(screen.queryByText(/1:05/)).toBeNull());
    });

    it('keeps the reply and says so when the delete fails', async () => {
        api.deleteData.mockRejectedValue(new Error('503'));
        render(<MyReplies />);
        fireEvent.click(await screen.findByRole('button', { name: /delete/i }));
        fireEvent.click(screen.getByRole('button', { name: 'Delete reply' }));

        expect(await screen.findByRole('alert')).toBeTruthy();
        expect(screen.getByText(/1:05/)).toBeTruthy();
    });
});
