import { render, screen, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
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

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({
    getData: vi.fn().mockResolvedValue({ available: true }),
    patchData: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('@vox-pop/web-auth/lib/firebase/client', () => ({ storage: {} }));

vi.mock('firebase/storage', () => ({
  ref: vi.fn(),
  uploadBytes: vi.fn(),
  getDownloadURL: vi.fn(),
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
};

describe('ProfileSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
});
