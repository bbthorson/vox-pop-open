import { render } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import React from 'react';
import AuthPageLayout from './AuthPageLayout';

describe('AuthPageLayout', () => {
  it('renders children', () => {
    const { getByText } = render(<AuthPageLayout>Test Content</AuthPageLayout>);
    expect(getByText('Test Content')).toBeDefined();
  });

  /*
   * Regression: the login pages had two "Skip to main content" links and two
   * elements with `id="main-content"`. AppLayout, which wraps these pages,
   * owns the skip link and its `<main>` target; this layout must not add its own.
   */
  it('leaves the skip link and its target to AppLayout', () => {
    const { container, queryByText } = render(<AuthPageLayout>x</AuthPageLayout>);
    expect(container.querySelector('#main-content')).toBeNull();
    expect(queryByText('Skip to main content')).toBeNull();
  });

  /*
   * Regression: the login card rendered top-aligned on desktop instead of
   * centered in the viewport.
   *
   * FocusCard centers itself with `flex-grow` + `justify-center`, which only
   * works if every ancestor up to AppLayout's `<main class="flex-1 min-h-0 flex
   * flex-col">` both TAKES the available height and PASSES it on as a flex
   * container. This wrapper is the only link in that chain, and it was neither
   * — a bare `outline-none` block. FocusCard then collapsed to content height
   * and `justify-center` had no free space to distribute.
   *
   * Asserting on classes rather than geometry is deliberate: jsdom has no
   * layout engine, so computed positions are all zero and a geometric test
   * would pass against the broken markup too.
   */
  it('grows to fill its parent and stays a flex column, so FocusCard can center', () => {
    const { container } = render(<AuthPageLayout>x</AuthPageLayout>);
    const target = container.querySelector('[data-testid="auth-page-layout"]');

    // Claims the free height from `<main>` …
    expect(target?.classList.contains('flex-1')).toBe(true);
    // … can shrink below intrinsic content height (flexbox min-height:auto) …
    expect(target?.classList.contains('min-h-0')).toBe(true);
    // … and passes that height on to FocusCard's `flex-grow`.
    expect(target?.classList.contains('flex')).toBe(true);
    expect(target?.classList.contains('flex-col')).toBe(true);
  });
});
