import { render, screen } from '@testing-library/react';
import FocusCard from './FocusCard';
import { describe, it, expect } from 'vitest';
import React from 'react';

describe('FocusCard', () => {
  it('renders children', () => {
    render(<FocusCard><div>Test Content</div></FocusCard>);
    expect(screen.getByText('Test Content')).toBeDefined();
  });

  // `data-*` attributes land on the inner (sized) container, not the outer
  // centering wrapper — callers style/target the card itself. This used to be
  // written against `data-recording`, the attribute behind the old breathing
  // glow; that feature is gone, so the case now uses an arbitrary attribute to
  // assert the forwarding behavior it was really covering all along.
  it('forwards data-* attributes to the inner container', () => {
    const { container } = render(<FocusCard data-state="open"><div>Test Content</div></FocusCard>);
    const element = container.querySelector('[data-state="open"]');
    expect(element).not.toBeNull();
    expect(element?.classList.contains('w-full')).toBe(true);
  });

  it('passes other props to the inner container', () => {
     const { container } = render(<FocusCard id="test-id" className="test-class"><div>Test Content</div></FocusCard>);
     const element = container.querySelector('#test-id');
     expect(element).not.toBeNull();
     expect(element?.classList.contains('test-class')).toBe(true);
  });
});
