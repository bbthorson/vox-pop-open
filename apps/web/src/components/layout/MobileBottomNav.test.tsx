import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MobileBottomNav } from './MobileBottomNav';
import { DashboardTabProvider } from '@/contexts/DashboardTabContext';

const switchTab = vi.fn();

function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <DashboardTabProvider value={{ activeTab: 'replies', switchTab, resetNonce: 0 }}>
      {children}
    </DashboardTabProvider>
  );
}

describe('MobileBottomNav', () => {
  // `switchTab` is module-scoped, so without this the "not called" assertions
  // below would see calls from earlier tests.
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders with standardized data-testids', () => {
    render(<MobileBottomNav />, { wrapper: Wrapper });
    expect(screen.getByTestId('mobile-nav-container')).toBeDefined();
    expect(screen.getByTestId('mobile-nav-link-replies')).toBeDefined();
    expect(screen.getByTestId('mobile-nav-link-relationships')).toBeDefined();
  });

  it('calls switchTab when a nav button is clicked', () => {
    render(<MobileBottomNav />, { wrapper: Wrapper });
    const relationshipsButton = screen.getByTestId('mobile-nav-link-relationships');

    fireEvent.click(relationshipsButton);

    expect(switchTab).toHaveBeenCalledWith('relationships');
  });

  // S4: the tabs are real URLs, so the nav items have to be anchors. As
  // <button>s there was no long-press "Open in new tab" and no Cmd-click.
  describe('nav items are links (S4)', () => {
    it('renders an anchor pointing at the tab URL', () => {
      render(<MobileBottomNav />, { wrapper: Wrapper });
      const link = screen.getByTestId('mobile-nav-link-relationships');

      expect(link.tagName).toBe('A');
      // Rooted at `/` rather than the legacy `/dashboard?tab=…`, which
      // reached the same page only via a 307 in next.config.
      expect(link.getAttribute('href')).toBe('/?tab=relationships');
    });

    it('handles a plain click in-app instead of navigating', () => {
      render(<MobileBottomNav />, { wrapper: Wrapper });
      const link = screen.getByTestId('mobile-nav-link-relationships');

      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(event);

      expect(switchTab).toHaveBeenCalledWith('relationships');
      expect(event.defaultPrevented).toBe(true);
    });

    it('lets a Cmd-click through to the browser', () => {
      render(<MobileBottomNav />, { wrapper: Wrapper });
      const link = screen.getByTestId('mobile-nav-link-relationships');

      const event = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        metaKey: true,
      });
      link.dispatchEvent(event);

      // Not intercepted: the browser opens the href in a new tab. jsdom logs
      // "Not implemented: navigation" here for the same reason — it tries to
      // follow the href — which is the evidence this test wants.
      expect(switchTab).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });
  });

  // S2: the nav is fixed, so AppLayout's <main> has to reserve exactly its
  // height. Both sides read `--mobile-nav-height` — see AppLayout.test.tsx for
  // the other half of this pair.
  describe('safe-area sizing', () => {
    it('takes its height from the shared nav-height variable', () => {
      render(<MobileBottomNav />, { wrapper: Wrapper });
      const classes = screen.getByTestId('mobile-nav-container').className.split(/\s+/);
      expect(classes).toContain('h-[var(--mobile-nav-height)]');
      expect(classes).not.toContain('h-16');
    });

    it('does not use content-box sizing, which added the inset to the height', () => {
      render(<MobileBottomNav />, { wrapper: Wrapper });
      const classes = screen.getByTestId('mobile-nav-container').className.split(/\s+/);
      // With content-box sizing, a 4rem height plus the inset padding made
      // the nav's real height 64px + inset while <main> reserved a flat 64px.
      expect(classes).not.toContain('box-content');
      // The padding stays: it keeps the buttons off the home indicator.
      expect(classes).toContain('pb-[env(safe-area-inset-bottom)]');
    });
  });

  // S5: `specs/design-system.md` §6 reserves 50 for modals/dialogs/dropdowns
  // and gives 40 to sidebars. The nav is the mobile sidebar, not a modal.
  describe('stacking order (S5)', () => {
    it('sits on the sidebar layer, not the modal layer', () => {
      render(<MobileBottomNav />, { wrapper: Wrapper });
      const classes = screen.getByTestId('mobile-nav-container').className.split(/\s+/);
      expect(classes).toContain('z-40');
      // At z-50 it tied with every sheet/dialog/dropdown overlay, so which one
      // painted on top fell through to DOM order.
      expect(classes).not.toContain('z-50');
    });
  });
});
