import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import OrganizationSettings from './OrganizationSettings';

describe('OrganizationSettings', () => {
  it('states the empty case rather than rendering nothing', () => {
    render(<OrganizationSettings organizations={[]} />);

    expect(screen.getByText(/not a member of any organizations/i)).toBeDefined();
  });

  it('lists memberships when there are any', () => {
    render(<OrganizationSettings organizations={[{ id: 'o1', name: 'Acme Pod', slug: 'acme', role: 'owner' }]} />);

    expect(screen.getByText('Acme Pod')).toBeDefined();
    expect(screen.getByText('@acme · owner')).toBeDefined();
  });

  it('sells nothing and promises nothing: no upsell, no "Soon" rows', () => {
    // Org management belongs to the org's own settings (2026-10-28); a
    // person's settings only list memberships.
    render(<OrganizationSettings organizations={[]} />);

    expect(screen.queryByText(/Creator Pro/i)).toBeNull();
    expect(screen.queryByText('Soon')).toBeNull();
    expect(screen.queryByText('Create an organization')).toBeNull();
  });
});
