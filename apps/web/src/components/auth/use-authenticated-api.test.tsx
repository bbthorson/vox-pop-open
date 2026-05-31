import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { AuthPort } from '@vox-pop/core/ports/auth-port';
import { ok, err } from '@vox-pop/core/ports/auth-port';
import type { TokenProvider } from '@/lib/api/authenticated-client';

/**
 * Tests for `useAuthenticatedApi` (Phase C) — the AuthPort-backed
 * replacement for `useAuth().authenticatedApi`. We mock
 * `createAuthenticatedApi` to capture the `TokenProvider` the hook builds,
 * then assert the hook's own logic: it unwraps the adapter's
 * `Result<string, AuthError>` into the legacy `string | null` and passes
 * `forceRefresh` through. (The HTTP transport itself is
 * `createAuthenticatedApi`'s concern, not this hook's.)
 */

const captured: TokenProvider[] = [];
const sentinelClient = { __tag: 'authenticated-api' };

vi.mock('@/lib/api/authenticated-client', () => ({
    createAuthenticatedApi: (tokenProvider: TokenProvider) => {
        captured.push(tokenProvider);
        return sentinelClient;
    },
}));

// Imported AFTER the mock so the hook picks up the mocked factory.
const { useAuthenticatedApi } = await import('./use-authenticated-api');
const { AuthAdapterScope } = await import('./auth-adapter-scope');

function makeAdapter(getToken: AuthPort['getToken']): AuthPort {
    return {
        subscribe: () => () => {},
        getState: () => ({ status: 'signed-out' }),
        whenReady: () => Promise.resolve(ok({ status: 'signed-out' })),
        getToken,
        getRecaptchaVerifier: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signIn: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmSignIn: () => Promise.resolve(err({ code: 'not-signed-in' })),
        isEmailSignInLink: () => false,
        linkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmLinkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signOut: () => Promise.resolve(err({ code: 'not-signed-in' })),
    };
}

function renderWith(getToken: AuthPort['getToken']) {
    const adapter = makeAdapter(getToken);
    return renderHook(() => useAuthenticatedApi(), {
        wrapper: ({ children }) => <AuthAdapterScope adapter={adapter}>{children}</AuthAdapterScope>,
    });
}

beforeEach(() => {
    captured.length = 0;
});

describe('useAuthenticatedApi', () => {
    it('returns the composed client from createAuthenticatedApi', () => {
        const { result } = renderWith(() => Promise.resolve(ok('tok')));
        expect(result.current).toBe(sentinelClient);
    });

    it('TokenProvider unwraps ok(token) → the token string', async () => {
        renderWith(() => Promise.resolve(ok('tok-123')));
        const tp = captured[0];
        await expect(tp.getToken()).resolves.toBe('tok-123');
    });

    it('TokenProvider unwraps err → null (legacy contract)', async () => {
        renderWith(() => Promise.resolve(err({ code: 'not-signed-in' })));
        const tp = captured[0];
        await expect(tp.getToken()).resolves.toBeNull();
    });

    it('does NOT log benign errors (not-signed-in / hydrating)', async () => {
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
        renderWith(() => Promise.resolve(err({ code: 'not-signed-in' })));
        await captured[0].getToken();
        renderWith(() => Promise.resolve(err({ code: 'hydrating' })));
        await captured[captured.length - 1].getToken();
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
    });

    it('logs non-benign errors (e.g. refresh-failed) but still returns null', async () => {
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
        renderWith(() => Promise.resolve(err({ code: 'refresh-failed', cause: 'token revoked' })));
        await expect(captured[0].getToken()).resolves.toBeNull();
        expect(spy).toHaveBeenCalledWith(
            '[useAuthenticatedApi] token retrieval failed:',
            expect.objectContaining({ code: 'refresh-failed' }),
        );
        spy.mockRestore();
    });

    it('passes forceRefresh through to adapter.getToken', async () => {
        const getToken = vi.fn<AuthPort['getToken']>(() => Promise.resolve(ok('t')));
        renderWith(getToken);
        await captured[0].getToken(true);
        expect(getToken).toHaveBeenCalledWith({ forceRefresh: true });
        await captured[0].getToken(false);
        expect(getToken).toHaveBeenCalledWith({ forceRefresh: false });
    });

    it('is stable across re-renders (memoized on the adapter)', () => {
        const adapter = makeAdapter(() => Promise.resolve(ok('tok')));
        const { result, rerender } = renderHook(() => useAuthenticatedApi(), {
            wrapper: ({ children }) => <AuthAdapterScope adapter={adapter}>{children}</AuthAdapterScope>,
        });
        const first = result.current;
        rerender();
        expect(result.current).toBe(first);
        // createAuthenticatedApi invoked once despite two renders.
        expect(captured).toHaveLength(1);
    });
});
