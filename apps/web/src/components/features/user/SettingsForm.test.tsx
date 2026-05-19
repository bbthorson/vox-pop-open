import { render, screen, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import SettingsForm from './SettingsForm';
import { ProfileView } from 'shared/types';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
    replace: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/components/auth/FirebaseAuthProvider', () => ({
  useAuth: () => ({
    user: { uid: 'user-1', phoneNumber: '+1234567890' },
    logout: vi.fn(),
    // CallForwardingSetup (rendered inside SettingsForm) reads
    // `authenticatedApi.telephony.{get,post,delete}` to hit
    // apps/telephony directly post-PR-E4. Stub all three so the
    // component renders; the test doesn't assert on telephony calls.
    authenticatedApi: {
      telephony: {
        get: vi.fn().mockResolvedValue({ data: null }),
        post: vi.fn().mockResolvedValue({ data: null }),
        delete: vi.fn().mockResolvedValue(undefined),
      },
    },
  }),
}));

// Mock Notifications to avoid browser API errors
vi.mock('@/components/notifications/NotificationManager', () => ({
  EnableNotificationsButton: () => <div data-testid="mock-notifications-button" />
}));

vi.mock('@/lib/firebase/client', () => ({
  storage: {},
}));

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

describe('SettingsForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders with standardized data-testids', async () => {
    await act(async () => {
      render(<SettingsForm initialData={mockProfile} />);
    });

    expect(screen.getByTestId('settings-handle-input')).toBeDefined();
    expect(screen.getByTestId('settings-bio-input')).toBeDefined();
    expect(screen.getByTestId('settings-save-button')).toBeDefined();
    expect(screen.getByTestId('settings-logout-button')).toBeDefined();
  });
});