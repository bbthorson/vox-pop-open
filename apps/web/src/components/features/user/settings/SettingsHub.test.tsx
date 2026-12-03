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

async function renderHub(props: Partial<React.ComponentProps<typeof SettingsHub>> = {}) {
  await act(async () => {
    render(<SettingsHub handle="testuser" isCreatorPro={false} organizationCount={0} {...props} />);
  });
}

describe('SettingsHub', () => {
  it('renders one row per web section, driven by the shared registry', async () => {
    await renderHub({ organizationCount: 1 });

    for (const section of settingsSectionsFor('web')) {
      expect(screen.getByTestId(`settings-section-${section.id}`)).toBeDefined();
      expect(screen.getByText(section.label)).toBeDefined();
    }
    expect(screen.getByTestId('settings-logout-button')).toBeDefined();
  });

  it('always links Call routing, with no channel strip to depend on', async () => {
    // It used to be reachable only from a strip that rendered nothing while
    // loading or when its request failed.
    await renderHub();

    expect(screen.getByTestId('settings-section-calls').getAttribute('href')).toBe('/settings/calls');
  });

  it('marks Call routing Creator Pro for a free account', async () => {
    await renderHub({ isCreatorPro: false });
    expect(screen.getByText('Creator Pro')).toBeDefined();
  });

  it('drops the Creator Pro marker for a paid account', async () => {
    await renderHub({ isCreatorPro: true });
    expect(screen.queryByText('Creator Pro')).toBeNull();
  });

  it('flags a missing handle on the profile row', async () => {
    await renderHub({ handle: null });
    expect(screen.getByText('Set a handle to publish your profile')).toBeDefined();
  });

  it('lists Organizations only to a member, with the count', async () => {
    await renderHub({ organizationCount: 2 });
    expect(screen.getByTestId('settings-section-organizations')).toBeDefined();
    expect(screen.getByText('2 organizations')).toBeDefined();
  });

  it('leaves Organizations off for someone in none', async () => {
    await renderHub({ organizationCount: 0 });
    expect(screen.queryByTestId('settings-section-organizations')).toBeNull();
  });

  it('has one "Settings" heading, not two', async () => {
    await renderHub();
    expect(screen.getAllByText('Settings')).toHaveLength(1);
  });

  it('links to the creator public page when a handle is set', async () => {
    await renderHub({ handle: 'alice' });
    const link = screen.getByTestId('settings-public-profile-link');
    expect(link.getAttribute('href')).toMatch(/\/@alice$/);
  });

  it('omits the public page link when handle is unset', async () => {
    await renderHub({ handle: null });
    expect(screen.queryByTestId('settings-public-profile-link')).toBeNull();
  });
});
