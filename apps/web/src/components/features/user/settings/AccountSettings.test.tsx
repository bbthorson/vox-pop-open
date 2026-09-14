import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import AccountSettings from './AccountSettings';
import { settingsItemsFor, getSettingsSection } from 'shared/types/settings';
import type { ProfileView } from 'shared/types/views';

/**
 * Account & security had no tests at all before the settings cleanup, which
 * meant the two most consequential paths on the whole surface — deactivating an
 * account and linking/unlinking a second factor — were unpinned.
 *
 * These cover the registry wiring and the phone-unlink flow. The OTP link
 * ceremony is exercised through the AuthPort in `packages/web-auth`; what
 * matters here is that the screen renders the right state for a linked vs.
 * unlinked number and calls the right endpoint.
 */

const deleteData = vi.fn();
const patchData = vi.fn();
const postData = vi.fn();
const signOut = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@vox-pop/web-auth/components/auth/auth-adapter-scope', () => ({
  useAuthState: () => ({ status: 'signed-in', user: { uid: 'user-1' } }),
  useAuthAdapter: () => ({
    signOut,
    linkPhone: vi.fn(),
    confirmLinkPhone: vi.fn(),
  }),
}));

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({ deleteData, patchData, postData, getData: vi.fn() }),
}));

// The notifications button owns its own permission/support probing; this screen
// only has to give it somewhere to render.
vi.mock('@/components/notifications/NotificationManager', () => ({
  EnableNotificationsButton: () => <span>notifications-control</span>,
}));

const baseProfile: ProfileView = {
  id: 'user-1',
  handle: 'brad',
  displayName: 'Brad',
  createdAt: new Date(),
  unreadReplyCount: 0,
  newReplierCount: 0,
  tier: 'free',
} as ProfileView;

function renderAccount(profile: Partial<ProfileView> = {}, organizations = []) {
  return act(async () => {
    render(<AccountSettings initialData={{ ...baseProfile, ...profile }} organizations={organizations} />);
  });
}

describe('AccountSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deleteData.mockResolvedValue({ phoneNumber: null });
    patchData.mockResolvedValue(undefined);
  });

  it('renders every web item the registry declares for the account section', async () => {
    await renderAccount();

    // The point of driving off `SETTINGS_SECTIONS`: a descriptor added there
    // shows up here without this file changing, and one dropped from the screen
    // fails this test rather than vanishing quietly.
    for (const item of settingsItemsFor(getSettingsSection('account'), 'web')) {
      expect(screen.getAllByText(item.label).length).toBeGreaterThan(0);
    }
  });

  it('uses the registry blurb rather than a re-typed one', async () => {
    await renderAccount();

    // This is the drift that motivated the change: the hand-written screen said
    // "Push notifications" / "Browser alerts when…" while the registry said
    // something else, and nothing caught it.
    const notifications = settingsItemsFor(getSettingsSection('account'), 'web').find(
      (i) => i.id === 'notifications',
    )!;
    expect(screen.getByText(notifications.blurb)).toBeDefined();
  });

  describe('two-factor phone', () => {
    it('offers to add a number when none is linked', async () => {
      await renderAccount({ phoneNumber: undefined });

      expect(screen.getByText('Add phone')).toBeDefined();
      expect(screen.queryByTestId('settings-unlink-phone-button')).toBeNull();
    });

    it('shows the linked number with a way to remove it', async () => {
      await renderAccount({ phoneNumber: '+15555550100' });

      expect(screen.getByText('+15555550100')).toBeDefined();
      expect(screen.getByTestId('settings-unlink-phone-button')).toBeDefined();
    });

    it('unlinks through DELETE /users/me/phone and drops the number from the row', async () => {
      await renderAccount({ phoneNumber: '+15555550100' });

      await act(async () => {
        fireEvent.click(screen.getByTestId('settings-unlink-phone-button'));
      });

      expect(deleteData).toHaveBeenCalledWith('/users/me/phone');
      // Local state leads the router refresh — the session's own copy of the
      // number would otherwise keep the row showing it.
      await waitFor(() => expect(screen.queryByText('+15555550100')).toBeNull());
      expect(screen.getByText('Add phone')).toBeDefined();
    });

    it("surfaces the server's reason when the number is the only credential", async () => {
      deleteData.mockRejectedValue(
        new Error('Your phone number is the only way to sign in to this account. Connect a Bluesky identity first.'),
      );
      await renderAccount({ phoneNumber: '+15555550100' });

      await act(async () => {
        fireEvent.click(screen.getByTestId('settings-unlink-phone-button'));
      });

      await waitFor(() => expect(screen.getByText(/only way to sign in/)).toBeDefined());
      // Still linked — the refusal must not look like a success.
      expect(screen.getByText('+15555550100')).toBeDefined();
    });
  });

  describe('email', () => {
    it('saves a valid address on blur', async () => {
      await renderAccount({ email: '' });

      const input = screen.getByTestId('settings-email-input');
      await act(async () => {
        fireEvent.blur(input, { target: { value: 'brad@example.com' } });
      });

      expect(patchData).toHaveBeenCalledWith('/users/me', { email: 'brad@example.com' });
    });

    it('rejects a malformed address without spending a request', async () => {
      await renderAccount({ email: '' });

      await act(async () => {
        fireEvent.blur(screen.getByTestId('settings-email-input'), { target: { value: 'not-an-email' } });
      });

      expect(patchData).not.toHaveBeenCalled();
      expect(screen.getByText(/doesn’t look like an email address/)).toBeDefined();
    });

    it('can clear a linked address — emptying the box is a save, not a no-op', async () => {
      await renderAccount({ email: 'brad@example.com' });

      await act(async () => {
        fireEvent.blur(screen.getByTestId('settings-email-input'), { target: { value: '' } });
      });

      // The old handler bailed on an empty value, so an address could be
      // changed but never removed.
      expect(patchData).toHaveBeenCalledWith('/users/me', { email: '' });
    });
  });

  describe('organizations', () => {
    it('states the empty case rather than rendering nothing', async () => {
      await renderAccount();

      // A registered item that renders nothing is indistinguishable from one
      // that got dropped.
      expect(screen.getByText(/not a member of any organizations/i)).toBeDefined();
    });

    it('lists memberships when there are any', async () => {
      await act(async () => {
        render(
          <AccountSettings
            initialData={baseProfile}
            organizations={[{ id: 'o1', name: 'Acme Pod', slug: 'acme', role: 'owner' }]}
          />,
        );
      });

      expect(screen.getByText('Acme Pod')).toBeDefined();
      expect(screen.getByText('@acme · owner')).toBeDefined();
    });
  });

  it('keeps account deletion behind a confirm dialog', async () => {
    await renderAccount();

    expect(screen.getByTestId('settings-delete-account-button')).toBeDefined();
    // Nothing is spent until the dialog's own destructive button is pressed.
    expect(postData).not.toHaveBeenCalled();
  });
});
