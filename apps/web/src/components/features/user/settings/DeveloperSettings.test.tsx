import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import DeveloperSettings from './DeveloperSettings';

// The panel's own behaviour is `ApiKeysPanel.test.tsx`'s; here it only has to
// be the thing the `api-keys` item renders.
vi.mock('./ApiKeysPanel', () => ({
  default: ({ item }: { item: { label: string } }) => <div data-testid="api-keys-panel">{item.label}</div>,
}));
vi.mock('./McpPanel', () => ({
  default: ({ item }: { item: { label: string } }) => <div data-testid="mcp-panel">{item.label}</div>,
}));

describe('DeveloperSettings', () => {
  it('renders the API keys and MCP server panels once each, without duplicate headings', () => {
    render(<DeveloperSettings />);
    expect(screen.getByTestId('api-keys-panel')).toBeDefined();
    expect(screen.getByTestId('mcp-panel')).toBeDefined();
    expect(screen.getAllByText('API keys')).toHaveLength(1);
    expect(screen.getAllByText('MCP server')).toHaveLength(1);
  });
});
