import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AppSidebar } from './AppSidebar';
import { TooltipProvider } from '@vox-pop/ui/components/ui/tooltip';
import { DashboardTabProvider } from '@/contexts/DashboardTabContext';

const switchTab = vi.fn();

function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <DashboardTabProvider value={{ activeTab: 'replies', switchTab, resetNonce: 0 }}>
      <TooltipProvider>
        {children}
      </TooltipProvider>
    </DashboardTabProvider>
  );
}

describe('AppSidebar', () => {
  // `switchTab` is module-scoped; reset so per-test call assertions are honest.
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders with standardized data-testids', () => {
    render(<AppSidebar />, { wrapper: Wrapper });
    expect(screen.getByTestId('sidebar-container')).toBeDefined();
    expect(screen.getByTestId('sidebar-logo')).toBeDefined();
    expect(screen.getByTestId('sidebar-nav-link-replies')).toBeDefined();
    expect(screen.getByTestId('sidebar-nav-link-relationships')).toBeDefined();
  });

  it('calls switchTab when a nav button is clicked', () => {
    render(<AppSidebar />, { wrapper: Wrapper });
    const relationshipsButton = screen.getByTestId('sidebar-nav-link-relationships');

    fireEvent.click(relationshipsButton);

    expect(switchTab).toHaveBeenCalledWith('relationships');
  });

  // S4: as <button>s these had no href, so no hover URL preview, no
  // middle-click, no Cmd-click, no "Open in new tab".
  describe('nav items are links (S4)', () => {
    it('renders an anchor pointing at the tab URL', () => {
      render(<AppSidebar />, { wrapper: Wrapper });
      const link = screen.getByTestId('sidebar-nav-link-prompts');

      expect(link.tagName).toBe('A');
      // Rooted at `/` rather than the legacy `/dashboard?tab=…`, which
      // reached the same page only via a 307 in next.config.
      expect(link.getAttribute('href')).toBe('/?tab=prompts');
    });

    it('handles a plain click in-app instead of navigating', () => {
      render(<AppSidebar />, { wrapper: Wrapper });
      const link = screen.getByTestId('sidebar-nav-link-prompts');

      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(event);

      expect(switchTab).toHaveBeenCalledWith('prompts');
      expect(event.defaultPrevented).toBe(true);
    });

    it('lets a Cmd-click through to the browser', () => {
      render(<AppSidebar />, { wrapper: Wrapper });
      const link = screen.getByTestId('sidebar-nav-link-prompts');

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
});
