import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { AuthPort, AuthState } from '@vox-pop/web-auth/ports/auth-port';
import { ok, err } from '@vox-pop/web-auth/ports/auth-port';
import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import { PublicPageHeaderAction } from './PublicPromptHeaderActions';

/**
 * Regression test added with the Phase C read-state migration of
 * `PublicPageHeaderAction` from legacy `useAuth()` (`user`/`loading`) to
 * `useAuthState()`. Renders the component under an `AuthAdapterScope` with
 * a fake adapter in each state and asserts the rendered affordance — this
 * exercises the real `useAuthState` → `useSyncExternalStore` seam, not a
 * mock of it.
 */

function fakeAdapter(state: AuthState): AuthPort {
    return {
        // Static fake: the state never changes, so `subscribe` registers
        // nothing and never notifies (calling the callback synchronously on
        // subscribe is a useSyncExternalStore anti-pattern). The value is
        // read via `getState`/`getSnapshot`. Transition-driven re-render is
        // covered separately in auth-adapter-scope.test.tsx.
        subscribe: () => () => {},
        getState: () => state,
        whenReady: () => Promise.resolve(ok(state)),
        getToken: () => Promise.resolve(err({ code: 'not-signed-in' })),
        getRecaptchaVerifier: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signIn: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmSignIn: () => Promise.resolve(err({ code: 'not-signed-in' })),
        linkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmLinkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signOut: () => Promise.resolve(err({ code: 'not-signed-in' })),
    };
}

function renderInState(state: AuthState) {
    return render(
        <AuthAdapterScope adapter={fakeAdapter(state)}>
            <PublicPageHeaderAction />
        </AuthAdapterScope>,
    );
}

describe('PublicPageHeaderAction', () => {
    // Both destinations live on the INBOX origin, not this app. These
    // assertions previously required the *relative* `/dashboard` and `/login`,
    // which is exactly the bug: apps/public serves neither route, so each
    // resolved against `prompts.` → the `[handle]` catch-all → 404. Absolute
    // is the contract now, and these tests hold it.
    const INBOX = APP_CONFIG.INBOX_BASE_URL;

    it('signed-in → links to the dashboard on the inbox origin', () => {
        renderInState({ status: 'signed-in', user: { uid: 'u-1', phoneNumber: null } });
        const link = screen.getByRole('link', { name: /my dashboard/i });
        expect(link).toHaveAttribute('href', `${INBOX}/dashboard`);
    });

    it('signed-out → shows the sign-in link on the inbox origin', () => {
        renderInState({ status: 'signed-out' });
        const link = screen.getByRole('link', { name: /sign in/i });
        expect(link).toHaveAttribute('href', `${INBOX}/login`);
    });

    it('hydrating → shows the sign-in default (not the dashboard icon)', () => {
        // Server/first-paint snapshot is signed-out; hydrating is treated
        // as "not signed-in" → the sign-in affordance, never the dashboard.
        renderInState({ status: 'hydrating' });
        expect(screen.getByRole('link', { name: /sign in/i })).toHaveAttribute(
            'href',
            `${INBOX}/login`,
        );
        expect(screen.queryByRole('link', { name: /my dashboard/i })).toBeNull();
    });

    it('never emits a same-origin link — apps/public serves no auth routes', () => {
        // The regression guard: a relative href here is always a 404 in
        // production, and it's invisible in a unit test unless asserted.
        for (const state of [
            { status: 'signed-out' } as const,
            { status: 'signed-in', user: { uid: 'u-1', phoneNumber: null } } as const,
        ]) {
            const { unmount } = renderInState(state);
            for (const link of screen.getAllByRole('link')) {
                expect(link.getAttribute('href')).toMatch(/^https?:\/\//);
            }
            unmount();
        }
    });
});
