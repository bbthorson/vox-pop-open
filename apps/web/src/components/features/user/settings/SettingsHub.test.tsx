import { render, screen, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import SettingsHub from './SettingsHub';
import { settingsSectionsFor } from 'shared/types/settings';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@vox-pop/web-auth/components/auth/auth-adapter-scope', () => ({
  useAuthAdapter: () => ({
    signOut: vi.fn().mockResolvedValue({ ok: true, value: undefined }),
  }),
}));

describe('SettingsHub', () => {
  it('renders one row per web section except call routing, driven by the shared registry', async () => {
    await act(async () => {
      render(<SettingsHub handle="testuser" organizationCount={0} organizationsUnlocked={false} />);
    });

    // Call routing is the phone channel's settings, reached from its Configure
    // link, so the hub deliberately has no row for it.
    for (const section of settingsSectionsFor('web').filter((s) => s.id !== 'calls')) {
      expect(screen.getByTestId(`settings-section-${section.id}`)).toBeDefined();
      expect(screen.getByText(section.label)).toBeDefined();
    }
    expect(screen.queryByTestId('settings-section-calls')).toBeNull();
    expect(screen.getByTestId('settings-logout-button')).toBeDefined();
  });

  it('flags a missing handle on the profile row', async () => {
    await act(async () => {
      render(<SettingsHub handle={null} organizationCount={0} organizationsUnlocked={false} />);
    });

    expect(screen.getByText('Set a handle to publish your profile')).toBeDefined();
  });

  it('does not flag anything when the profile is complete', async () => {
    await act(async () => {
      render(<SettingsHub handle="testuser" organizationCount={2} organizationsUnlocked />);
    });

    expect(screen.queryByText('Set a handle to publish your profile')).toBeNull();
    expect(screen.getByText('2 organizations')).toBeDefined();
  });

  it('lists Organizations for everyone, marked Creator Pro when locked', async () => {
    await act(async () => {
      render(<SettingsHub handle="testuser" organizationCount={0} organizationsUnlocked={false} />);
    });
    expect(screen.getByTestId('settings-section-organizations')).toBeDefined();
    expect(screen.getByText('Creator Pro')).toBeDefined();
  });

  it('drops the Creator Pro marker once unlocked', async () => {
    await act(async () => {
      render(<SettingsHub handle="testuser" organizationCount={1} organizationsUnlocked />);
    });
    expect(screen.queryByText('Creator Pro')).toBeNull();
  });
});
