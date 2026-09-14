import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The right-hand control of the Notifications row in `/settings/account`.
 *
 * Every case has to render *something*: the row that hosts it carries a label
 * and a blurb, so a `null` return left a settings line with an empty right side
 * that read as broken rather than as unavailable. Both "unavailable" states are
 * pinned here because both used to be wrong — one rendered nothing at all, and
 * the other rendered a button that could not work.
 */

const state = {
  permission: null as NotificationPermission | null,
  fcmSupported: true,
  isTokenStored: false,
  requestPermission: vi.fn(),
  disableNotifications: vi.fn(),
};

vi.mock('@/hooks/use-notifications', () => ({
  useNotifications: () => state,
}));

const { EnableNotificationsButton } = await import('./NotificationManager');

describe('EnableNotificationsButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.permission = null;
    state.fcmSupported = true;
    state.isTokenStored = false;
  });

  it('says so instead of rendering nothing when the browser has no push support', () => {
    state.fcmSupported = false;
    const { container } = render(<EnableNotificationsButton />);

    // iOS Safari outside an installed PWA is the common case. Returning null
    // here left the row with a label, a blurb and a blank right-hand side.
    expect(container).not.toBeEmptyDOMElement();
    expect(screen.getByText('Not supported on this browser')).toBeDefined();
    expect(container.querySelector('button')).toBeNull();
  });

  it('points at browser settings when permission is denied, rather than offering a dead button', () => {
    state.permission = 'denied';
    const { container } = render(<EnableNotificationsButton />);

    // `Notification.requestPermission()` resolves `denied` immediately without
    // prompting, so the button that used to be here could only ever produce a
    // "denied" toast. The real control is not on this page.
    expect(screen.getByText('Blocked in your browser settings')).toBeDefined();
    expect(container.querySelector('button')).toBeNull();
    expect(state.requestPermission).not.toHaveBeenCalled();
  });

  it('offers to turn notifications on when permission has not been asked for', () => {
    render(<EnableNotificationsButton />);
    expect(screen.getByRole('button', { name: /turn on/i })).toBeDefined();
  });

  it('offers to turn them off once a token is stored', () => {
    state.permission = 'granted';
    state.isTokenStored = true;
    render(<EnableNotificationsButton />);
    expect(screen.getByRole('button', { name: /turn off/i })).toBeDefined();
  });
});
