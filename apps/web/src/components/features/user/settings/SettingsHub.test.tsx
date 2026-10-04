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
  it('renders one row per web section, driven by the shared registry', async () => {
    await act(async () => {
      render(<SettingsHub handle="testuser" organizationCount={0} />);
    });

    for (const section of settingsSectionsFor('web').filter((s) => s.id !== 'organizations')) {
      expect(screen.getByTestId(`settings-section-${section.id}`)).toBeDefined();
      expect(screen.getByText(section.label)).toBeDefined();
    }
    expect(screen.getByTestId('settings-logout-button')).toBeDefined();
  });

  it('flags a missing handle on the profile row', async () => {
    await act(async () => {
      render(<SettingsHub handle={null} organizationCount={0} />);
    });

    expect(screen.getByText('Set a handle to publish your profile')).toBeDefined();
  });

  it('does not flag anything when the profile is complete', async () => {
    await act(async () => {
      render(<SettingsHub handle="testuser" organizationCount={2} />);
    });

    expect(screen.queryByText('Set a handle to publish your profile')).toBeNull();
    expect(screen.getByText('2 organizations')).toBeDefined();
  });

  it('lists the organizations stub only for someone who belongs to an org', async () => {
    await act(async () => {
      render(<SettingsHub handle="testuser" organizationCount={0} />);
    });
    expect(screen.queryByTestId('settings-section-organizations')).toBeNull();
  });
});
