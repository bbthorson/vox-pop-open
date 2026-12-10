import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { router, setParams } from '../expo-router-stub';

const completeAtprotoCallbackMock = vi.fn();

vi.mock('@/auth/atproto-login', () => ({
    completeAtprotoCallback: (params: unknown) => completeAtprotoCallbackMock(params),
}));

import AuthCallback from '../../../app/auth/callback';

describe('AuthCallback screen', () => {
    beforeEach(() => {
        completeAtprotoCallbackMock.mockReset();
    });

    it('exchanges the deep-link code and routes to / on success', async () => {
        setParams({ code: 'one-time-code' });
        completeAtprotoCallbackMock.mockResolvedValue({ status: 'signed-in' });

        render(<AuthCallback />);

        await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'));
        expect(completeAtprotoCallbackMock).toHaveBeenCalledWith({
            code: 'one-time-code',
            error: undefined,
        });
    });

    it('returns to /login without an error banner when cancelled', async () => {
        setParams({ error: 'cancelled' });
        completeAtprotoCallbackMock.mockResolvedValue({ status: 'cancelled' });

        render(<AuthCallback />);

        await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/login'));
    });

    it('returns to /login with the error message when exchange fails', async () => {
        setParams({ code: 'expired-code' });
        completeAtprotoCallbackMock.mockRejectedValue(
            new Error('Sign-in expired before it completed. Please try again.'),
        );

        render(<AuthCallback />);

        await waitFor(() =>
            expect(router.replace).toHaveBeenCalledWith({
                pathname: '/login',
                params: { error: 'Sign-in expired before it completed. Please try again.' },
            }),
        );
    });
});
