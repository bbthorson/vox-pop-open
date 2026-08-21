import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * What `requireProfile` does when the profile read FAILS, as opposed to when it
 * comes back empty. The two were conflated, and the conflation shipped a bug
 * with a memorable shape: on 2026-08-21 a rate limiter on the BFF collapsed into
 * one platform-wide bucket, `GET /users/me` began returning 429, and every
 * signed-in creator was redirected into the onboarding wizard and asked to
 * choose a username they had owned for months.
 *
 * The guard could not tell "the API refused this read" from "this person has not
 * onboarded", so it reported the former as the latter — and the user-facing
 * story ("We couldn't load your profile. Complete setup below") pointed at the
 * account rather than at the outage.
 */

vi.mock('server-only', () => ({}));

const redirect = vi.fn((path: string) => {
    // Next's `redirect()` throws to unwind the render; the tests assert on the
    // call, but the throw has to be modelled or execution would fall through
    // into branches the real function never reaches.
    const err = new Error(`NEXT_REDIRECT:${path}`);
    (err as Error & { digest: string }).digest = `NEXT_REDIRECT;replace;${path};307;`;
    throw err;
});

vi.mock('next/navigation', () => ({
    redirect: (path: string) => redirect(path),
}));

const getCachedUserByUid = vi.fn();
vi.mock('@vox-pop/bff-client/server-proxy', () => ({
    serverProxy: { users: { getCachedUserByUid: (uid: string) => getCachedUserByUid(uid) } },
}));

vi.mock('@/lib/auth/require-session', () => ({
    requireSession: async () => ({ uid: 'user-1' }),
}));

// React `cache()` memoizes per request; in a test there is no request scope, so
// unwrap it to the bare function and let each case call it fresh.
vi.mock('react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react')>();
    return { ...actual, cache: <T,>(fn: T) => fn };
});

const { requireProfile } = await import('./require-profile.js');
const { ServerProxyHttpError } = await import('@vox-pop/bff-client/server-proxy-http');

beforeEach(() => {
    vi.clearAllMocks();
});

describe('requireProfile — a failed read is not an onboarding state', () => {
    it('rethrows a 429 instead of routing the user into onboarding', async () => {
        getCachedUserByUid.mockRejectedValue(new ServerProxyHttpError(429, '/api/v1/users/me'));

        await expect(requireProfile()).rejects.toThrow(/429/);
        expect(redirect).not.toHaveBeenCalled();
    });

    it('rethrows a 5xx instead of routing the user into onboarding', async () => {
        getCachedUserByUid.mockRejectedValue(new ServerProxyHttpError(502, '/api/v1/users/me'));

        await expect(requireProfile()).rejects.toThrow(/502/);
        expect(redirect).not.toHaveBeenCalled();
    });

    it('rethrows a transport failure, which carries no status at all', async () => {
        getCachedUserByUid.mockRejectedValue(new Error('fetch failed'));

        await expect(requireProfile()).rejects.toThrow('fetch failed');
        expect(redirect).not.toHaveBeenCalled();
    });

    it('never sends anyone to /onboard, whatever the failure', async () => {
        // The specific regression: `/onboard?error=invalid_profile` for an
        // existing account with a valid handle.
        for (const failure of [
            new ServerProxyHttpError(429, '/api/v1/users/me'),
            new ServerProxyHttpError(500, '/api/v1/users/me'),
            new Error('boom'),
        ]) {
            getCachedUserByUid.mockRejectedValue(failure);
            await expect(requireProfile()).rejects.toBeTruthy();
        }

        expect(redirect.mock.calls.flat().some((p) => String(p).includes('/onboard'))).toBe(false);
    });
});

describe('requireProfile — a refused credential is a sign-out', () => {
    it.each([401, 403])('redirects a %i to login, not to onboarding', async (status) => {
        getCachedUserByUid.mockRejectedValue(new ServerProxyHttpError(status, '/api/v1/users/me'));

        await expect(requireProfile()).rejects.toThrow(/NEXT_REDIRECT/);
        expect(redirect).toHaveBeenCalledWith('/login');
    });
});

describe('requireProfile — the ordinary paths still work', () => {
    it('returns the uid and profile on success', async () => {
        const profile = { id: 'user-1', handle: 'bbthorson' };
        getCachedUserByUid.mockResolvedValue(profile);

        await expect(requireProfile()).resolves.toEqual({ uid: 'user-1', profile });
        expect(redirect).not.toHaveBeenCalled();
    });

    it('redirects to login when the account genuinely has no profile', async () => {
        // A 200 carrying null — signed in, never provisioned. Distinct from
        // every case above: nothing failed.
        getCachedUserByUid.mockResolvedValue(null);

        await expect(requireProfile()).rejects.toThrow(/NEXT_REDIRECT/);
        expect(redirect).toHaveBeenCalledWith('/login');
    });
});
