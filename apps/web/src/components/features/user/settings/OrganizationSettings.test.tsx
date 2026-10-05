import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import OrganizationSettings from './OrganizationSettings';
import { getSettingsSection, settingsItemsFor } from 'shared/types/settings';

describe('OrganizationSettings', () => {
  it('states the empty case rather than rendering nothing', () => {
    render(<OrganizationSettings organizations={[]} unlocked />);

    expect(screen.getByText(/not a member of any organizations/i)).toBeDefined();
  });

  it('lists memberships when there are any', () => {
    render(<OrganizationSettings organizations={[{ id: 'o1', name: 'Acme Pod', slug: 'acme', role: 'owner' }]} unlocked />);

    expect(screen.getByText('Acme Pod')).toBeDefined();
    expect(screen.getByText('@acme · owner')).toBeDefined();
  });

  it('shows every unbuilt management item from the registry, marked Soon', () => {
    render(<OrganizationSettings organizations={[]} unlocked />);

    const planned = settingsItemsFor(getSettingsSection('organizations'), 'web').filter((i) => i.comingSoon);
    expect(planned.length).toBeGreaterThan(0);
    for (const item of planned) {
      expect(screen.getByText(item.label)).toBeDefined();
    }
    expect(screen.getAllByText('Soon')).toHaveLength(planned.length);
  });

  it('leads with the Creator Pro upsell and hides memberships when locked', () => {
    render(<OrganizationSettings organizations={[]} unlocked={false} />);

    expect(screen.getByText('Share an inbox with your team')).toBeDefined();
    expect(screen.queryByText(/not a member of any organizations/i)).toBeNull();
    // The roadmap rows stay visible, just inactive.
    expect(screen.getByText('Create an organization')).toBeDefined();
  });
});
