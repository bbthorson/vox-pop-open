import React from 'react';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * The notification nag — July audit finding **M2**.
 *
 * It opened over an empty dashboard on every load, behind a full-screen overlay
 * that swallowed the first click. These pin the two halves of the fix: it waits
 * for the user to have actually received something, and "not now" is permanent.
 */

const notifications = {
    permission: 'default' as NotificationPermission | null,
    fcmSupported: true,
    isLoading: false,
    requestPermission: vi.fn(),
    disableNotifications: vi.fn(),
};
const badge = { counts: { unreadCount: 0, newReplierCount: 0 } };

vi.mock('@/hooks/use-notifications', () => ({ useNotifications: () => notifications }));
vi.mock('@/hooks/use-badge-counts', () => ({ useBadgeCounts: () => badge }));

const { PermissionCheckModal } = await import('./PermissionCheckModal');

/** Render, then run past the "let the dashboard land first" delay. */
function renderAndSettle() {
    render(<PermissionCheckModal />);
    act(() => {
        vi.advanceTimersByTime(5000);
    });
}

const isOpen = () => screen.queryByText("Don't miss a beat") !== null;

describe('PermissionCheckModal', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        window.localStorage.clear();
        notifications.permission = 'default';
        notifications.fcmSupported = true;
        notifications.isLoading = false;
        notifications.requestPermission.mockResolvedValue(true);
        badge.counts = { unreadCount: 1, newReplierCount: 0 };
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('does not ask a user who has never received a reply', () => {
        badge.counts = { unreadCount: 0, newReplierCount: 0 };
        renderAndSettle();

        // Asking on arrival, before the product has done anything, is the
        // permission-prompt antipattern this finding was about.
        expect(isOpen()).toBe(false);
    });

    it('asks once there is a reply waiting', () => {
        renderAndSettle();
        expect(isOpen()).toBe(true);
    });

    it('renders nothing at all where push is unsupported', () => {
        notifications.fcmSupported = false;
        const { container } = render(<PermissionCheckModal />);
        expect(container).toBeEmptyDOMElement();
    });

    it('does not ask when permission is already denied', () => {
        notifications.permission = 'denied';
        renderAndSettle();

        // `Notification.requestPermission()` resolves denied without prompting,
        // so the modal would have nothing to offer.
        expect(isOpen()).toBe(false);
    });

    it('stays shut on the next load once dismissed', () => {
        renderAndSettle();
        fireEvent.click(screen.getByText('Not now'));
        expect(isOpen()).toBe(false);

        // A fresh mount is what a full page load looks like. `hasPrompted` used
        // to be component state, so this is precisely where it came back.
        renderAndSettle();
        expect(isOpen()).toBe(false);
    });

    it('stays shut on the next load after the user enables', async () => {
        renderAndSettle();
        await act(async () => {
            fireEvent.click(screen.getByText('Turn on notifications'));
        });
        expect(notifications.requestPermission).toHaveBeenCalled();

        renderAndSettle();
        expect(isOpen()).toBe(false);
    });

    it('closes after a refused request rather than stranding the user in a modal', async () => {
        notifications.requestPermission.mockResolvedValue(false);
        renderAndSettle();
        await act(async () => {
            fireEvent.click(screen.getByText('Turn on notifications'));
        });

        // The old handler had a dead `if (granted) setIsOpen(false)` followed by
        // an unconditional one; the outcome was right, the code said otherwise.
        expect(isOpen()).toBe(false);
    });

    it('falls back to session-only suppression when localStorage throws', () => {
        const setItem = vi
            .spyOn(Storage.prototype, 'setItem')
            .mockImplementation(() => {
                throw new Error('private window');
            });
        const getItem = vi
            .spyOn(Storage.prototype, 'getItem')
            .mockImplementation(() => {
                throw new Error('private window');
            });

        renderAndSettle();
        // A blocked store must not take the dashboard down with it — the modal
        // still opens and still closes; it just cannot remember across loads.
        expect(isOpen()).toBe(true);
        fireEvent.click(screen.getByText('Not now'));
        expect(isOpen()).toBe(false);

        setItem.mockRestore();
        getItem.mockRestore();
    });
});
