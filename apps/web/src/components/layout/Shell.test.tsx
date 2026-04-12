import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import Shell from './Shell';

describe('Shell', () => {
  it('renders with standardized data-testid', () => {
    render(<Shell>Content</Shell>);
    expect(screen.getByTestId('layout-shell')).toBeDefined();
  });
});
