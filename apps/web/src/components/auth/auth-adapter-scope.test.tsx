import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { AuthPort, AuthState } from '@vox-pop/core/ports/auth-port';
import { ok, err } from '@vox-pop/core/ports/auth-port';
import { AuthAdapterScope, useAuthAdapter, useAuthState } from './auth-adapter-scope';
import { stubAuthAdapter } from '@/lib/auth/stub-adapter';

/**
 * Tests for the Step 6 `AuthAdapterScope` / `useAuthAdapter`
 * (`specs/drafts/auth-finalization-plan.md` § Phase A, Step 6).
 *
 * The scope is a thin context: it injects an `AuthPort` into a subtree and
 * defaults to the Firebase-free stub when none is provided. (The real
 * Firebase adapter wiring + SSR fallback lives in
 * `lib/auth/firebase-adapter-instance.ts` and isn't exercised here.)
 */

// A minimal identifiable fake adapter — only the methods these tests touch
// need real behavior; the rest satisfy the interface.
function makeFakeAdapter(state: AuthState): AuthPort {
    return {
        subscribe: (cb) => {
            cb(state);
            return () => {};
        },
        getState: () => state,
        whenReady: () => Promise.resolve(ok(state)),
        getToken: () => Promise.resolve(err({ code: 'not-signed-in' })),
        getRecaptchaVerifier: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signIn: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmSignIn: () => Promise.resolve(err({ code: 'not-signed-in' })),
        isEmailSignInLink: () => false,
        linkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmLinkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signOut: () => Promise.resolve(err({ code: 'not-signed-in' })),
    };
}

describe('useAuthAdapter', () => {
    it('returns the stub adapter when no scope is mounted', () => {
        const { result } = renderHook(() => useAuthAdapter());
        expect(result.current).toBe(stubAuthAdapter);
        expect(result.current.getState()).toEqual({ status: 'signed-out' });
    });

    it('returns the injected adapter inside a scope', () => {
        const fake = makeFakeAdapter({
            status: 'signed-in',
            user: { uid: 'u-1', phoneNumber: '+15555550100' },
        });
        const { result } = renderHook(() => useAuthAdapter(), {
            wrapper: ({ children }) => (
                <AuthAdapterScope adapter={fake}>{children}</AuthAdapterScope>
            ),
        });
        expect(result.current).toBe(fake);
        expect(result.current.getState()).toMatchObject({ status: 'signed-in' });
    });

    it('defaults to the stub when a scope is mounted without an adapter prop', () => {
        const { result } = renderHook(() => useAuthAdapter(), {
            wrapper: ({ children }) => <AuthAdapterScope>{children}</AuthAdapterScope>,
        });
        expect(result.current).toBe(stubAuthAdapter);
    });

    it('a nested scope overrides the outer one', () => {
        const outer = makeFakeAdapter({ status: 'signed-out' });
        const inner = makeFakeAdapter({
            status: 'signed-in',
            user: { uid: 'inner', phoneNumber: null },
        });
        const { result } = renderHook(() => useAuthAdapter(), {
            wrapper: ({ children }) => (
                <AuthAdapterScope adapter={outer}>
                    <AuthAdapterScope adapter={inner}>{children}</AuthAdapterScope>
                </AuthAdapterScope>
            ),
        });
        expect(result.current).toBe(inner);
    });
});

// A mutable fake that can push state transitions to subscribers — needed
// to exercise useAuthState's subscription behavior.
function makeMutableAdapter(initial: AuthState) {
    let state = initial;
    const subs = new Set<(s: AuthState) => void>();
    const adapter: AuthPort = {
        subscribe: (cb) => {
            subs.add(cb);
            cb(state);
            return () => {
                subs.delete(cb);
            };
        },
        getState: () => state,
        whenReady: () => Promise.resolve(ok(state)),
        getToken: () => Promise.resolve(err({ code: 'not-signed-in' })),
        getRecaptchaVerifier: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signIn: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmSignIn: () => Promise.resolve(err({ code: 'not-signed-in' })),
        isEmailSignInLink: () => false,
        linkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmLinkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signOut: () => Promise.resolve(err({ code: 'not-signed-in' })),
    };
    const emit = (next: AuthState) => {
        state = next;
        for (const cb of subs) cb(next);
    };
    return { adapter, emit };
}

describe('useAuthState', () => {
    it('returns the stub adapter state (signed-out) outside any scope', () => {
        const { result } = renderHook(() => useAuthState());
        expect(result.current).toEqual({ status: 'signed-out' });
    });

    it('returns the injected adapter current state', () => {
        const { adapter } = makeMutableAdapter({
            status: 'signed-in',
            user: { uid: 'u-1', phoneNumber: null },
        });
        const { result } = renderHook(() => useAuthState(), {
            wrapper: ({ children }) => (
                <AuthAdapterScope adapter={adapter}>{children}</AuthAdapterScope>
            ),
        });
        expect(result.current).toMatchObject({ status: 'signed-in' });
    });

    it('re-renders when the adapter transitions', () => {
        const { adapter, emit } = makeMutableAdapter({ status: 'hydrating' });
        const { result } = renderHook(() => useAuthState(), {
            wrapper: ({ children }) => (
                <AuthAdapterScope adapter={adapter}>{children}</AuthAdapterScope>
            ),
        });
        expect(result.current).toEqual({ status: 'hydrating' });
        act(() => {
            emit({ status: 'signed-in', user: { uid: 'u-9', phoneNumber: '+15555550199' } });
        });
        expect(result.current).toMatchObject({ status: 'signed-in' });
    });
});
