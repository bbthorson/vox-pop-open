import React from 'react';
import { render } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuthPort, AuthState } from '@vox-pop/web-auth/ports/auth-port';
import { ok, err } from '@vox-pop/web-auth/ports/auth-port';
import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import NotificationManager from './NotificationManager';

/**
 * Regression test for the effect-gating nit Gemini surfaced in PR #540:
 * React runs hooks before the `if (status !== 'signed-in') return null`
 * early return, so the App-Badge effect used to fire for signed-out users too.
 * It is now gated internally on `isSignedIn`; this asserts the badge API stays
 * untouched while signed-out (apart from clearing a stale badge), and runs once
 * signed-in.
 */

// Only EnableNotificationsButton reads this hook; stub it so the module
// import resolves and NotificationManager's own render path is unaffected.
vi.mock('@/hooks/use-notifications', () => ({
    useNotifications: () => ({
        permission: null,
        pushSupported: true,
        isTokenStored: false,
        requestPermission: vi.fn(),
        disableNotifications: vi.fn(),
    }),
}));

const { useBadgeCounts } = vi.hoisted(() => ({
    useBadgeCounts: vi.fn(() => ({ counts: { unreadCount: 0 } })),
}));
vi.mock('@/hooks/use-badge-counts', () => ({ useBadgeCounts }));

vi.mock('sonner', () => ({ toast: vi.fn() }));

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

function renderWith(state: AuthState) {
    return render(
        <AuthAdapterScope adapter={fakeAdapter(state)}>
            <NotificationManager />
        </AuthAdapterScope>,
    );
}

const SIGNED_IN: AuthState = {
    status: 'signed-in',
    user: { uid: 'user-1', phoneNumber: '+1234567890' },
};

describe('NotificationManager', () => {
    beforeEach(() => {
        // jsdom has no App Badge API by default; install spies so we can
        // assert the badge effect's gating either way.
        (navigator as unknown as { setAppBadge: unknown }).setAppBadge = vi.fn(
            () => Promise.resolve(),
        );
        (navigator as unknown as { clearAppBadge: unknown }).clearAppBadge = vi.fn(
            () => Promise.resolve(),
        );
    });

    it('signed-out → no badge set, clears any stale badge', () => {
        useBadgeCounts.mockReturnValue({ counts: { unreadCount: 3 } });

        renderWith({ status: 'signed-out' });

        expect(navigator.setAppBadge).not.toHaveBeenCalled();
        // The badge is cleared on the signed-out branch so a stale count
        // from a prior session doesn't linger on the device icon.
        expect(navigator.clearAppBadge).toHaveBeenCalledTimes(1);
    });

    it('signed-in → writes the badge count', () => {
        useBadgeCounts.mockReturnValue({ counts: { unreadCount: 3 } });

        renderWith(SIGNED_IN);

        expect(navigator.setAppBadge).toHaveBeenCalledWith(3);
    });
});
