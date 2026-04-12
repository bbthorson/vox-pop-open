import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { AppHeader } from './AppHeader';

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
}));

describe('AppHeader', () => {
  it('renders dashboard variant with standardized data-testids', () => {
    render(<AppHeader variant="dashboard" title="Dashboard" showSettings />);
    expect(screen.getByTestId('header-container')).toBeDefined();
    expect(screen.getByTestId('header-settings-button')).toBeDefined();
  });

  it('renders public variant with standardized data-testids', () => {
    render(<AppHeader variant="public" />);
    expect(screen.getByTestId('header-container')).toBeDefined();
    expect(screen.getByTestId('header-logo')).toBeDefined();
  });
});
