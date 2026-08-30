import React from 'react';
import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuthPort, AuthState } from '@vox-pop/web-auth/ports/auth-port';
import { ok, err } from '@vox-pop/web-auth/ports/auth-port';
import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useNotifications } from './use-notifications';

/**
 * Regression test added with the Phase C migration of `useNotifications`
 * off legacy `useAuth()` (`user` / `authenticatedApi`) onto
 * `useAuthState()` + `useAuthenticatedApi()`. The hook gates its
 * token-registration HTTP calls on the signed-in `user`, so we assert the
 * signed-out path short-circuits (toast + no HTTP) without reaching the
 * authenticated API. Exercises the real `useAuthState` / `useAuthenticatedApi`
 * seams under an `AuthAdapterScope`, not a mock of them.
 */

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));

vi.mock('sonner', () => ({
    toast: Object.assign(vi.fn(), { error: toastError, success: vi.fn() }),
}));

// FCM client surface: report supported so the signed-out gate (not the
// unsupported gate) is the one under test.
//
// Targets `messaging-client`, which is the only Firebase module the hook
// imports. It used to mock the `client` barrel instead — a leftover from before
// FCM was split onto its own `firebase/app` + `firebase/messaging` entry point,
// which made the `getToken` assertion below vacuous: it was watching a module
// nothing under test had loaded.
vi.mock('@vox-pop/web-auth/lib/firebase/messaging-client', () => ({
    app: { __app: true },
    getMessaging: vi.fn(() => ({})),
    getToken: vi.fn(() => Promise.resolve('fcm-token')),
    onMessage: vi.fn(),
    isFcmSupported: vi.fn(() => Promise.resolve(true)),
}));

function fakeAdapter(state: AuthState): AuthPort {
    return {
        subscribe: () => () => {},
        getState: () => state,
        whenReady: () => Promise.resolve(ok(state)),
        getToken: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signIn: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmSignIn: () => Promise.resolve(err({ code: 'not-signed-in' })),
        linkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmLinkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signOut: () => Promise.resolve(err({ code: 'not-signed-in' })),
    };
}

function makeWrapper(state: AuthState) {
    const Wrapper = ({ children }: { children: React.ReactNode }) => (
        <AuthAdapterScope adapter={fakeAdapter(state)}>{children}</AuthAdapterScope>
    );
    return Wrapper;
}

describe('useNotifications', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('signed-out → requestPermission short-circuits with a login toast', async () => {
        const { result } = renderHook(() => useNotifications(), {
            wrapper: makeWrapper({ status: 'signed-out' }),
        });

        let returned: boolean | undefined;
        await act(async () => {
            returned = await result.current.requestPermission();
        });

        expect(returned).toBe(false);
        expect(toastError).toHaveBeenCalledWith('Please log in first.');
    });

    /**
     * iOS Safari exposes no `Notification` global unless the site is installed
     * to the home screen. `fcmSupported` starts optimistically `true` and only
     * flips after the async `isFcmSupported()` probe resolves, so the
     * `checkTokenStatus` effect runs at least once with the guard open — and
     * used to read `Notification.permission` unguarded, throwing
     * `ReferenceError: Notification is not defined`.
     *
     * The throw happens inside an async callback invoked from an effect, so it
     * surfaces as an *unhandled rejection* rather than a render error — which
     * is why it has to be caught at the process level here. A listener on
     * jsdom's `window` never sees it, and asserting on the hook's return value
     * cannot see it either: both the broken and fixed versions leave
     * `permission` null and never reach `getToken`. The rejection IS the bug.
     */
    it('survives a browser with no Notification API (iOS Safari)', async () => {
        const original = Object.getOwnPropertyDescriptor(globalThis, 'Notification');
        // @ts-expect-error — deleting a DOM global to mimic iOS Safari.
        delete globalThis.Notification;
        expect('Notification' in globalThis).toBe(false);

        const rejections: unknown[] = [];
        const onRejection = (reason: unknown) => rejections.push(reason);
        process.on('unhandledRejection', onRejection);

        try {
            renderHook(() => useNotifications(), {
                wrapper: makeWrapper({
                    status: 'signed-in',
                    user: { uid: 'u1' },
                } as unknown as AuthState),
            });

            // Node decides a rejection is "unhandled" only after the microtask
            // queue drains, so a real macrotask turn is required here.
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 20));
            });

            expect(rejections.map(String).join('\n')).not.toMatch(/Notification/);
            expect(rejections).toEqual([]);
        } finally {
            process.off('unhandledRejection', onRejection);
            if (original) Object.defineProperty(globalThis, 'Notification', original);
        }
    });

    it('signed-out → disableNotifications is a no-op', async () => {
        const { result } = renderHook(() => useNotifications(), {
            wrapper: makeWrapper({ status: 'signed-out' }),
        });

        await act(async () => {
            await result.current.disableNotifications();
        });

        // No token lookup or HTTP — the guard returns before touching FCM.
        const { getToken } = await import('@vox-pop/web-auth/lib/firebase/messaging-client');
        expect(getToken).not.toHaveBeenCalled();
    });
});
