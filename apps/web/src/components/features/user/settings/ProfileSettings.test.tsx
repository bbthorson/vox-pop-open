import { render, screen, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import ProfileSettings from './ProfileSettings';
import { ProfileView } from 'shared/types/views';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
    replace: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@vox-pop/web-auth/components/auth/auth-adapter-scope', () => ({
  useAuthState: () => ({
    status: 'signed-in',
    user: { uid: 'user-1', phoneNumber: '+1234567890' },
  }),
  useAuthAdapter: () => ({
    signOut: vi.fn().mockResolvedValue({ ok: true, value: undefined }),
  }),
}));

const patchData = vi.fn().mockResolvedValue(undefined);
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({
    getData: vi.fn().mockResolvedValue({ available: true }),
    patchData,
    raw: vi.fn(),
  }),
}));

// Avatar upload goes through the BFF.
vi.mock('@vox-pop/bff-client/upload-avatar', () => ({
  uploadAvatarViaBff: vi.fn().mockResolvedValue('https://cdn.test/avatar.png'),
}));

const mockProfile: ProfileView = {
  id: 'user-1',
  handle: 'testuser',
  displayName: 'Test User',
  bio: 'Test bio',
  avatarUrl: 'https://test.com/avatar.jpg',
  createdAt: new Date(),
  unreadReplyCount: 0,
  newReplierCount: 0,
  // Required since `tier` gained a `.default('free')` — `GET /users/me` always
  // returns one, so a fixture without it modelled an impossible response.
  tier: 'free',
};

describe('ProfileSettings', () => {
  it('links to the live public page at the saved handle', async () => {
    await act(async () => {
      render(<ProfileSettings initialData={mockProfile} />);
    });
    const link = screen.getByTestId('profile-view-public-page');
    expect(link.getAttribute('href')).toMatch(/\/@testuser$/);
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('has no live-page link before a handle is saved', async () => {
    await act(async () => {
      render(<ProfileSettings initialData={{ ...mockProfile, handle: null }} />);
    });
    expect(screen.queryByTestId('profile-view-public-page')).toBeNull();
  });

  it('renders the published-profile fields with standardized data-testids', async () => {
    await act(async () => {
      render(<ProfileSettings initialData={mockProfile} />);
    });

    expect(screen.getByTestId('settings-handle-input')).toBeDefined();
    expect(screen.getByTestId('settings-displayname-input')).toBeDefined();
    expect(screen.getByTestId('settings-bio-input')).toBeDefined();
    expect(screen.getByTestId('settings-website-input')).toBeDefined();
    expect(screen.getByTestId('settings-save-button')).toBeDefined();
  });

  it('keeps operational controls off the published-profile screen', async () => {
    // The screen/route split is the whole redesign: everything rendered here is
    // published, so an email field or a sign-out button appearing would mean the
    // separation regressed.
    await act(async () => {
      render(<ProfileSettings initialData={mockProfile} />);
    });

    expect(screen.queryByTestId('settings-email-input')).toBeNull();
    expect(screen.queryByTestId('settings-logout-button')).toBeNull();
  });

  it('shows the atproto handle in place of an editable one, and saves without it', async () => {
    const linked: ProfileView = {
      ...mockProfile,
      handle: 'test.example.com',
      bluesky: { handle: 'test.example.com', did: 'did:plc:abc' },
    };
    await act(async () => {
      render(<ProfileSettings initialData={linked} />);
    });

    expect(screen.queryByTestId('settings-handle-input')).toBeNull();
    expect(screen.getByTestId('settings-handle-atproto').textContent).toBe('@test.example.com');
    expect(screen.getByTestId('profile-view-public-page').getAttribute('href')).toMatch(/\/@test\.example\.com$/);

    await act(async () => {
      fireEvent.click(screen.getByTestId('settings-save-button'));
    });
    expect(patchData).toHaveBeenCalledTimes(1);
    expect(patchData.mock.calls[0][1]).not.toHaveProperty('handle');
  });
});
