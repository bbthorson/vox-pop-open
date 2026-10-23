import React from 'react';
import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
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

// The browser push surface. Reports supported so the signed-out gate (not the
// unsupported gate) is the one under test; `getCurrentSubscription` is the call
// the "disable" no-op assertion below watches.
const { getCurrentSubscription } = vi.hoisted(() => ({
    getCurrentSubscription: vi.fn(() => Promise.resolve(null)),
}));
vi.mock('@/lib/push/web-push-client', () => ({
    VAPID_PUBLIC_KEY: 'test-public-key',
    isWebPushSupported: () => true,
    getCurrentSubscription,
    subscribeToPush: vi.fn(),
    toPushDevice: vi.fn(),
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
     * to the home screen. `pushSupported` starts optimistically `true` and only
     * flips after the mount effect probes the browser, so the
     * `checkTokenStatus` effect runs at least once with the guard open — and
     * used to read `Notification.permission` unguarded, throwing
     * `ReferenceError: Notification is not defined`.
     *
     * The throw happens inside an async callback invoked from an effect, so it
     * surfaces as an *unhandled rejection* rather than a render error — which
     * is why it has to be caught at the process level here. A listener on
     * jsdom's `window` never sees it, and asserting on the hook's return value
     * cannot see it either: both the broken and fixed versions leave
     * `permission` null and never reach the subscription lookup. The rejection IS the bug.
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

        // No subscription lookup or HTTP — the guard returns before touching the browser.
        expect(getCurrentSubscription).not.toHaveBeenCalled();
    });
});
