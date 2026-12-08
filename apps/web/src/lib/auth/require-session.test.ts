// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { SESSION_COOKIE_NAME } from '@vox-pop/bff-client/constants';

vi.mock('server-only', () => ({}));
vi.mock('react', () => ({
    cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

const cookieGet = vi.fn();
vi.mock('next/headers', () => ({
    cookies: vi.fn(async () => ({ get: cookieGet })),
}));

const redirectMock = vi.fn((path: string): never => {
    throw new Error(`NEXT_REDIRECT:${path}`);
});
vi.mock('next/navigation', () => ({
    redirect: redirectMock,
}));

const verifySessionCookieMock = vi.fn();
vi.mock('@vox-pop/bff-client/session-verifier', () => ({
    verifySessionCookie: verifySessionCookieMock,
}));

const { requireSession } = await import('./require-session');

describe('requireSession', () => {
    it('redirects to login when the session cookie is missing', async () => {
        cookieGet.mockReturnValue(undefined);

        await expect(requireSession()).rejects.toThrow('NEXT_REDIRECT:/login');
        expect(cookieGet).toHaveBeenCalledWith(SESSION_COOKIE_NAME);
        expect(verifySessionCookieMock).not.toHaveBeenCalled();
    });

    it('returns the verified session when the cookie is valid', async () => {
        const session = { uid: 'u-1', audience: 'creator' as const };
        cookieGet.mockReturnValue({ value: 'valid-jwt' });
        verifySessionCookieMock.mockResolvedValue(session);

        await expect(requireSession()).resolves.toEqual(session);
        expect(verifySessionCookieMock).toHaveBeenCalledWith('valid-jwt');
    });

    it('redirects to login when cookie verification throws', async () => {
        cookieGet.mockReturnValue({ value: 'expired-jwt' });
        verifySessionCookieMock.mockRejectedValue(new Error('JWTExpired'));
        vi.spyOn(console, 'error').mockImplementation(() => {});

        await expect(requireSession()).rejects.toThrow('NEXT_REDIRECT:/login');
        expect(redirectMock).toHaveBeenCalledWith('/login');
    });
});
