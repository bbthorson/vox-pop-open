import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import {
  APP_HEADER_BAR,
  APP_HEADER_BRAND_WORDMARK,
  APP_HEADER_LEFT,
  APP_HEADER_MEASURE,
  APP_HEADER_RIGHT,
  APP_HEADER_ROW,
} from '@vox-pop/ui/config/app-header';
import { AppHeader } from './AppHeader';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn() }),
}));

/** Every class in a space-separated Tailwind string is present on the element. */
function hasAllClasses(el: Element | null | undefined, classes: string) {
  const actual = new Set((el?.className ?? '').split(/\s+/));
  return classes.split(/\s+/).filter(Boolean).every((c) => actual.has(c));
}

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

  /**
   * Structural parity with apps/public's SiteHeader. The two bars are separate
   * components (this one is a Next client component; that one renders under
   * Astro), so nothing but a test stops one from being restyled inline and
   * drifting — which is exactly how they ended up disagreeing on the border
   * alpha, the measure, `shrink-0`, and the brand lockup.
   *
   * SiteHeader.test.tsx asserts the mirror of this against the same constants.
   */
  describe('shares @vox-pop/ui/config/app-header geometry with apps/public', () => {
    it('bar → row → left/right clusters, all from the shared contract', () => {
      render(<AppHeader variant="public" actions={<button type="button">Do</button>} />);
      const bar = screen.getByTestId('header-container');
      expect(hasAllClasses(bar, APP_HEADER_BAR)).toBe(true);

      const row = bar.firstElementChild;
      expect(hasAllClasses(row, APP_HEADER_ROW)).toBe(true);
      expect(row?.children).toHaveLength(2);
      expect(hasAllClasses(row?.firstElementChild, APP_HEADER_LEFT)).toBe(true);
      expect(hasAllClasses(row?.lastElementChild, APP_HEADER_RIGHT)).toBe(true);
    });

    it('dashboard keeps the shared bar, trading `relative` for `sticky`', () => {
      // The two are the same position group, so `cn`'s twMerge drops
      // `relative` — deliberate: a sticky bar is still a positioning context
      // for the centred slot, and the dashboard needs it pinned on scroll.
      render(<AppHeader variant="dashboard" showSettings />);
      const bar = screen.getByTestId('header-container');
      expect(bar).toHaveClass('sticky');
      expect(hasAllClasses(bar, APP_HEADER_BAR.replace('relative ', ''))).toBe(true);

      // Dashboard spans its column edge to edge — the sidebar is the gutter.
      expect(hasAllClasses(bar.firstElementChild, APP_HEADER_MEASURE.full)).toBe(true);
    });

    it('focus pages cap the row to the same measure the marketing bar uses', () => {
      render(<AppHeader variant="focus" />);
      const row = screen.getByTestId('header-container').firstElementChild;
      expect(hasAllClasses(row, APP_HEADER_MEASURE.wide)).toBe(true);
    });

    it('renders the wordmark at every width, in the shared brand font', () => {
      // Was `hidden md:block` — so on the dashboard, the one breakpoint that
      // showed the wordmark was the one that hides the whole lockup, and
      // mobile got a bare mark where apps/public showed a bare wordmark.
      render(<AppHeader variant="focus" />);
      const wordmark = screen.getByTestId('header-logo').querySelector('span');
      expect(hasAllClasses(wordmark, APP_HEADER_BRAND_WORDMARK)).toBe(true);
      expect(wordmark?.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    });
  });
});
