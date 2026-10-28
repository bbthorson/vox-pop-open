import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import AppLayout from './AppLayout';
import { usePathname, useSelectedLayoutSegments } from 'next/navigation';
import React, { useEffect } from 'react';
import { useDashboardTab } from '@/contexts/DashboardTabContext';
import { useUrlSyncedSelection } from '@/hooks/use-url-synced-selection';
import { DashboardLink } from './DashboardLink';

// Mock next/navigation
// Stable router mock so tests that want to assert on push/replace calls can
// reach the same vi.fn instances across re-renders. Without a module-scoped
// object, `useRouter()` returns a fresh `{push, replace}` on every invocation
// and the spies recorded across calls aren't comparable.
const mockRouter = { replace: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({
  usePathname: vi.fn(),
  // Chrome variant is now derived from the active route group via
  // useSelectedLayoutSegments (see useLayoutVariant); usePathname only drives
  // AppLayout's tab logic. Default to a dashboard segment list.
  useSelectedLayoutSegments: vi.fn(() => ['(dashboard)', 'dashboard']),
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(),
}));

// Mock child components to isolate AppLayout testing
let sidebarMountCount = 0;
vi.mock('@/components/layout/AppSidebar', () => ({
    AppSidebar: () => {
        useEffect(() => {
            sidebarMountCount++;
        }, []);
        return <div data-testid="mock-sidebar" />;
    }
}));

vi.mock('@/components/layout/AppHeader', () => ({
    AppHeader: () => <div data-testid="mock-header" />
}));
vi.mock('@/components/layout/MobileBottomNav', () => ({
    MobileBottomNav: () => <div data-testid="mock-mobile-nav" />
}));
vi.mock('@/components/features/user/PermissionCheckModal', () => ({
    PermissionCheckModal: () => <div data-testid="mock-permission-modal" />
}));

// Probe component to exercise the dashboard tab context from inside AppLayout.
function TabProbe() {
  const { activeTab, switchTab, resetNonce } = useDashboardTab();
  return (
    <div>
      <span data-testid="active-tab">{activeTab}</span>
      <span data-testid="reset-nonce">{resetNonce}</span>
      <button data-testid="go-inbox" onClick={() => switchTab('inbox')}>inbox</button>
      <button data-testid="go-relationships" onClick={() => switchTab('relationships')}>relationships</button>
    </div>
  );
}

describe('AppLayout', () => {
  beforeEach(() => {
    sidebarMountCount = 0;
    window.history.replaceState(null, '', '/');
  });

  it('renders with standardized data-testids', () => {
    vi.mocked(usePathname).mockReturnValue('/');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)']);
    render(<AppLayout>Content</AppLayout>);
    expect(screen.getByTestId('layout-main')).toBeDefined();
    expect(screen.getByTestId('mock-sidebar')).toBeDefined();
  });

  // S2, the other half of the pair pinned in MobileBottomNav.test.tsx. The nav
  // is `fixed`, so it doesn't occupy layout space — <main> must reserve its
  // full height or the last list row and "Load more" sit behind it. A flat
  // `pb-16` was 64px, while the nav's real height was 64px + the home-indicator
  // inset. Both now read `--mobile-nav-height`.
  it('reserves the mobile nav height under <main> on the dashboard', () => {
    vi.mocked(usePathname).mockReturnValue('/');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)']);
    render(<AppLayout>Content</AppLayout>);

    const classes = screen.getByTestId('layout-main').className.split(/\s+/);
    expect(classes).toContain('pb-[var(--mobile-nav-height)]');
    expect(classes).not.toContain('pb-16');
    // Desktop has no bottom nav, so the reservation is dropped there.
    expect(classes).toContain('md:pb-0');
  });

  it('preserves Sidebar instance when navigating within dashboard', () => {
    vi.mocked(usePathname).mockReturnValue('/');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)']);
    const { rerender } = render(<AppLayout>Content</AppLayout>);

    expect(sidebarMountCount).toBe(1);

    // Re-render with same dashboard path (tab switching is client-side now)
    rerender(<AppLayout>Content</AppLayout>);

    // Mount count should still be 1 (indicating persistence)
    expect(sidebarMountCount).toBe(1);
  });

  it('switchTab clears selection params and bumps resetNonce (reset to list)', () => {
    vi.mocked(usePathname).mockReturnValue('/');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)']);
    window.history.replaceState(
      null,
      '',
      '/?tab=relationships&replyId=r1&person=p1&promptId=q1&view=prompts&theirPromptId=t1',
    );

    render(<AppLayout><TabProbe /></AppLayout>);
    expect(screen.getByTestId('reset-nonce').textContent).toBe('0');

    fireEvent.click(screen.getByTestId('go-inbox'));

    // Nonce bumped so the target tab resets its detail + scroll.
    expect(screen.getByTestId('reset-nonce').textContent).toBe('1');
    // Selection params dropped; the active tab is always reflected in the URL
    // (#4), so switching to Inbox writes `tab=inbox` (no longer stripped).
    expect(window.location.search).not.toContain('replyId');
    expect(window.location.search).not.toContain('person');
    // `promptId` is the Prompts tab's selection AND the Inbox's prompt filter.
    // Leaving it on the URL is what made the post-publish landing
    // (`?tab=prompts&promptId=<new>&share=1`) hand the Inbox a filter pinned to
    // a prompt with no replies yet, so the feed came up empty.
    expect(window.location.search).not.toContain('promptId');
    // The Relationships drill-in into a person's own prompts is tab-scoped too.
    expect(window.location.search).not.toContain('view=');
    expect(window.location.search).not.toContain('theirPromptId');
    expect(window.location.search).not.toContain('tab=relationships');
    expect(window.location.search).toContain('tab=inbox');
  });

  // R8. Every tab write used to be `replaceState`, so Back from Relationships
  // left the dashboard entirely instead of returning to Inbox — while a
  // comment here claimed each tab was "back-button-able".
  describe('tab switches are back-navigable (R8)', () => {
    function renderDashboard(url: string) {
      vi.mocked(usePathname).mockReturnValue('/');
      vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)']);
      window.history.replaceState(null, '', url);
      return render(<AppLayout><TabProbe /></AppLayout>);
    }

    it('pushes a history entry when the tab actually changes', () => {
      renderDashboard('/?tab=inbox');
      const before = window.history.length;

      fireEvent.click(screen.getByTestId('go-relationships'));

      expect(window.location.search).toContain('tab=relationships');
      expect(window.history.length).toBe(before + 1);
    });

    it('replaces, not pushes, when re-tapping the active tab', () => {
      renderDashboard('/?tab=inbox');
      const before = window.history.length;

      // A re-tap is a reset-to-list of the view you're already on. Pushing
      // here would stack duplicate entries and make Back look broken.
      fireEvent.click(screen.getByTestId('go-inbox'));

      expect(screen.getByTestId('reset-nonce').textContent).toBe('1');
      expect(window.history.length).toBe(before);
    });

    it('does not push while canonicalizing the landing URL', () => {
      // Landing on a bare `/` rewrites to `?tab=inbox`. That's cleanup of the
      // entry the user is already on — a push would make Back re-canonicalize
      // and trap them on the dashboard.
      const before = window.history.length;
      renderDashboard('/');

      expect(window.location.search).toContain('tab=inbox');
      expect(window.history.length).toBe(before);
    });

    it('restores the tab on browser back/forward', () => {
      renderDashboard('/?tab=inbox');
      fireEvent.click(screen.getByTestId('go-relationships'));
      expect(screen.getByTestId('active-tab').textContent).toBe('relationships');

      // jsdom does not run history traversal, so put the URL back the way a
      // Back would and fire the event the browser would fire.
      window.history.replaceState(null, '', '/?tab=inbox');
      fireEvent.popState(window);

      // Without the popstate listener the URL says inbox while the
      // Relationships tab stays rendered.
      expect(screen.getByTestId('active-tab').textContent).toBe('inbox');
    });

    it('resolves legacy tab aliases on back/forward too', () => {
      renderDashboard('/?tab=inbox');
      window.history.replaceState(null, '', '/?tab=people');
      fireEvent.popState(window);

      expect(screen.getByTestId('active-tab').textContent).toBe('relationships');
    });

    it('switches tab and selection when an in-content DashboardLink is clicked', () => {
      // "View in Relationships" was a plain <Link>: the URL changed but the
      // pathname stayed `/`, so the Inbox stayed on screen under it.
      function PersonProbe() {
        const [person] = useUrlSyncedSelection('person', null);
        return <span data-testid="person">{person ?? ''}</span>;
      }
      vi.mocked(usePathname).mockReturnValue('/');
      vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)']);
      window.history.replaceState(null, '', '/?tab=inbox&replyId=r1');
      render(
        <AppLayout>
          <TabProbe />
          <PersonProbe />
          <DashboardLink href="/?tab=relationships&person=jane">View</DashboardLink>
        </AppLayout>,
      );
      const before = window.history.length;

      fireEvent.click(screen.getByText('View'));

      expect(screen.getByTestId('active-tab').textContent).toBe('relationships');
      expect(screen.getByTestId('person').textContent).toBe('jane');
      expect(window.location.search).toBe('?tab=relationships&person=jane');
      // A navigation the user can undo with Back.
      expect(window.history.length).toBe(before + 1);
    });
  });

  // The Replies tab was renamed to Inbox. `replies` has to keep resolving —
  // it was the *default* tab for the whole life of the old name, so it's the
  // value most likely to be sitting in a bookmark or a shared link.
  it.each([
    ['replies', 'inbox'],
    ['people', 'relationships'],
    ['performance', 'prompts'],
  ])('canonicalizes the legacy ?tab=%s to ?tab=%s', (legacy, canonical) => {
    vi.mocked(usePathname).mockReturnValue('/');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)']);
    window.history.replaceState(null, '', `/?tab=${legacy}`);

    render(<AppLayout><TabProbe /></AppLayout>);

    expect(screen.getByTestId('active-tab').textContent).toBe(canonical);
    expect(window.location.search).toContain(`tab=${canonical}`);
  });

  it('re-tapping the active tab still bumps resetNonce', () => {
    vi.mocked(usePathname).mockReturnValue('/');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)']);
    window.history.replaceState(null, '', '/');

    render(<AppLayout><TabProbe /></AppLayout>);
    expect(screen.getByTestId('reset-nonce').textContent).toBe('0');

    // Tapping the already-active Inbox tab twice resets each time.
    fireEvent.click(screen.getByTestId('go-inbox'));
    expect(screen.getByTestId('reset-nonce').textContent).toBe('1');
    fireEvent.click(screen.getByTestId('go-inbox'));
    expect(screen.getByTestId('reset-nonce').textContent).toBe('2');
  });

  // AppLayout is mounted in the ROOT layout, so the tab-canonicalization
  // effect sees every route — not just the dashboard. It used to run
  // unguarded, rewriting /settings to `/?tab=inbox` and clobbering
  // /login's `?redirect=`.
  it('does not rewrite the URL of a (focus) route', () => {
    vi.mocked(usePathname).mockReturnValue('/settings');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(focus)', 'settings']);
    window.history.replaceState(null, '', '/settings');

    render(<AppLayout>Content</AppLayout>);

    expect(window.location.pathname).toBe('/settings');
    expect(window.location.search).not.toContain('tab=');
  });

  it('does not rewrite the URL of an (auth) route, preserving ?redirect=', () => {
    vi.mocked(usePathname).mockReturnValue('/login');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(auth)', 'login']);
    window.history.replaceState(null, '', '/login?redirect=%2Fsettings');

    render(<AppLayout>Content</AppLayout>);

    expect(window.location.pathname).toBe('/login');
    expect(window.location.search).toBe('?redirect=%2Fsettings');
  });

  it('still canonicalizes ?tab= on the dashboard', () => {
    vi.mocked(usePathname).mockReturnValue('/');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)']);
    // Legacy alias — should self-heal to the canonical `relationships`.
    window.history.replaceState(null, '', '/?tab=people');

    render(<AppLayout>Content</AppLayout>);

    expect(window.location.pathname).toBe('/');
    expect(window.location.search).toContain('tab=relationships');
  });

  it('canonicalizes the bare dashboard landing to ?tab=inbox', () => {
    vi.mocked(usePathname).mockReturnValue('/');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)']);
    window.history.replaceState(null, '', '/');

    render(<AppLayout>Content</AppLayout>);

    expect(window.location.search).toContain('tab=inbox');
  });

  it('canonicalizes on navigation back from a focus route to the dashboard', () => {
    vi.mocked(usePathname).mockReturnValue('/settings');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(focus)', 'settings']);
    window.history.replaceState(null, '', '/settings');
    const { rerender } = render(<AppLayout>Content</AppLayout>);
    expect(window.location.pathname).toBe('/settings');

    // Navigate back to the dashboard — the guard must not leave the tab
    // param permanently unset once we're on a dashboard route again.
    vi.mocked(usePathname).mockReturnValue('/');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)']);
    window.history.replaceState(null, '', '/');
    rerender(<AppLayout>Content</AppLayout>);

    expect(window.location.search).toContain('tab=inbox');
  });

  it('unmounts Sidebar when navigating from dashboard to focus route', () => {
    // 1. Initial render at /dashboard
    vi.mocked(usePathname).mockReturnValue('/');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)']);
    const { rerender } = render(<AppLayout>Content</AppLayout>);

    expect(screen.queryByTestId('mock-sidebar')).not.toBeNull();
    expect(sidebarMountCount).toBe(1);

    // 2. Navigate to /settings (focus group → focus variant, no sidebar)
    vi.mocked(usePathname).mockReturnValue('/settings');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(focus)', 'settings']);
    rerender(<AppLayout>Content</AppLayout>);

    // 3. Sidebar should be gone
    expect(screen.queryByTestId('mock-sidebar')).toBeNull();
    // Mount count stays 1 (it unmounted, but didn't mount again)
    expect(sidebarMountCount).toBe(1);
  });
});
