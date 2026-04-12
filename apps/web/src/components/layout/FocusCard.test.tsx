import { render, screen } from '@testing-library/react';
import FocusCard from './FocusCard';
import { describe, it, expect } from 'vitest';
import React from 'react';

describe('FocusCard', () => {
  it('renders children', () => {
    render(<FocusCard><div>Test Content</div></FocusCard>);
    expect(screen.getByText('Test Content')).toBeDefined();
  });

  it('applies data-recording attribute to the inner container', () => {
    const { container } = render(<FocusCard data-recording="true"><div>Test Content</div></FocusCard>);
    // The attribute is applied to the inner container.
    // Use querySelector to find the element with the attribute
    const element = container.querySelector('[data-recording="true"]');
    expect(element).not.toBeNull();
  });

  it('passes other props to the inner container', () => {
     const { container } = render(<FocusCard id="test-id" className="test-class"><div>Test Content</div></FocusCard>);
     const element = container.querySelector('#test-id');
     expect(element).not.toBeNull();
     expect(element?.classList.contains('test-class')).toBe(true);
  });
});
