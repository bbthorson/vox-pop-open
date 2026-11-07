import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { UserMenu } from './UserMenu';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

const signOut = vi.fn();
vi.mock('@vox-pop/web-auth/lib/auth/session-token-adapter', () => ({
    getSessionTokenAdapter: () => ({ signOut }),
}));

const toastError = vi.fn();
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => toastError(...a) } }));

describe('UserMenu', () => {
    // Before hydration a click on a JS-only trigger is dropped, so the trigger
    // stays a real /settings link that the menu enhances.
    it('keeps the trigger a real /settings link', () => {
        render(<UserMenu />);
        const trigger = screen.getByTestId('header-settings-button');
        expect(trigger.tagName).toBe('A');
        expect(trigger.getAttribute('href')).toBe('/settings');
        expect(trigger.getAttribute('aria-label')).toBe('Account menu');
    });

    it('opens to Settings and Log out', async () => {
        const user = userEvent.setup();
        render(<UserMenu />);
        await user.click(screen.getByTestId('header-settings-button'));

        expect((await screen.findByTestId('user-menu-settings')).getAttribute('href')).toBe('/settings');
        expect(screen.getByTestId('user-menu-logout')).toBeDefined();
    });

    it('signs out and goes home', async () => {
        signOut.mockResolvedValue({ ok: true });
        const user = userEvent.setup();
        render(<UserMenu />);
        await user.click(screen.getByTestId('header-settings-button'));
        await user.click(await screen.findByTestId('user-menu-logout'));

        await waitFor(() => expect(push).toHaveBeenCalledWith('/'));
        expect(signOut).toHaveBeenCalledTimes(1);
    });

    it('says so when sign-out fails, and stays put', async () => {
        signOut.mockResolvedValue({ ok: false });
        const user = userEvent.setup();
        render(<UserMenu />);
        await user.click(screen.getByTestId('header-settings-button'));
        await user.click(await screen.findByTestId('user-menu-logout'));

        await waitFor(() => expect(toastError).toHaveBeenCalledWith('Logout failed. Please try again.'));
        expect(push).not.toHaveBeenCalled();
    });
});
