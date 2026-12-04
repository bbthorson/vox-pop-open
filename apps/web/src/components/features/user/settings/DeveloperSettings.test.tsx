import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import DeveloperSettings from './DeveloperSettings';

// The panel's own behaviour is `ApiKeysPanel.test.tsx`'s; here it only has to
// be the thing the `api-keys` item renders.
vi.mock('./ApiKeysPanel', () => ({
  default: ({ item }: { item: { label: string } }) => <div data-testid="api-keys-panel">{item.label}</div>,
}));

describe('DeveloperSettings', () => {
  it('renders the API keys panel once, without a second heading over it', () => {
    render(<DeveloperSettings />);
    expect(screen.getByTestId('api-keys-panel')).toBeDefined();
    // The panel leads with its own label; a group heading would repeat it.
    expect(screen.getAllByText('API keys')).toHaveLength(1);
  });
});
