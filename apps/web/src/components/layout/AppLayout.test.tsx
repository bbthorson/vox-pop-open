import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import AppLayout from './AppLayout';
import { usePathname, useSelectedLayoutSegments } from 'next/navigation';
import React, { useEffect } from 'react';
import { useDashboardTab } from '@/contexts/DashboardTabContext';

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
vi.mock('@/components/layout/AppFooter', () => ({
    default: () => <div data-testid="mock-footer" />
}));
vi.mock('@/components/features/user/PermissionCheckModal', () => ({
    PermissionCheckModal: () => <div data-testid="mock-permission-modal" />
}));
vi.mock('@/components/public/PublicPromptHeaderActions', () => ({
    PublicPromptHeaderHandle: ({ handle }: { handle: string }) => <div data-testid="mock-handle">{handle}</div>,
    PublicPageHeaderAction: () => <div data-testid="mock-header-action" />,
}));

// Probe component to exercise the dashboard tab context from inside AppLayout.
function TabProbe() {
  const { switchTab, resetNonce } = useDashboardTab();
  return (
    <div>
      <span data-testid="reset-nonce">{resetNonce}</span>
      <button data-testid="go-replies" onClick={() => switchTab('replies')}>replies</button>
      <button data-testid="go-people" onClick={() => switchTab('people')}>people</button>
    </div>
  );
}

describe('AppLayout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sidebarMountCount = 0;
    window.history.replaceState(null, '', '/dashboard');
  });

  it('renders with standardized data-testids', () => {
    vi.mocked(usePathname).mockReturnValue('/dashboard');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)', 'dashboard']);
    render(<AppLayout>Content</AppLayout>);
    expect(screen.getByTestId('layout-main')).toBeDefined();
    expect(screen.getByTestId('mock-sidebar')).toBeDefined();
  });

  it('preserves Sidebar instance when navigating within dashboard', () => {
    vi.mocked(usePathname).mockReturnValue('/dashboard');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)', 'dashboard']);
    const { rerender } = render(<AppLayout>Content</AppLayout>);

    expect(sidebarMountCount).toBe(1);

    // Re-render with same dashboard path (tab switching is client-side now)
    rerender(<AppLayout>Content</AppLayout>);

    // Mount count should still be 1 (indicating persistence)
    expect(sidebarMountCount).toBe(1);
  });

  it('switchTab clears selection params and bumps resetNonce (reset to list)', () => {
    vi.mocked(usePathname).mockReturnValue('/dashboard');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)', 'dashboard']);
    window.history.replaceState(null, '', '/dashboard?tab=people&replyId=r1&person=p1');

    render(<AppLayout><TabProbe /></AppLayout>);
    expect(screen.getByTestId('reset-nonce').textContent).toBe('0');

    fireEvent.click(screen.getByTestId('go-replies'));

    // Nonce bumped so the target tab resets its detail + scroll.
    expect(screen.getByTestId('reset-nonce').textContent).toBe('1');
    // Selection params dropped; replies is the default tab so `tab` is stripped.
    expect(window.location.search).not.toContain('replyId');
    expect(window.location.search).not.toContain('person');
    expect(window.location.search).not.toContain('tab=people');
  });

  it('re-tapping the active tab still bumps resetNonce', () => {
    vi.mocked(usePathname).mockReturnValue('/dashboard');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)', 'dashboard']);
    window.history.replaceState(null, '', '/dashboard');

    render(<AppLayout><TabProbe /></AppLayout>);
    expect(screen.getByTestId('reset-nonce').textContent).toBe('0');

    // Tapping the already-active Replies tab twice resets each time.
    fireEvent.click(screen.getByTestId('go-replies'));
    expect(screen.getByTestId('reset-nonce').textContent).toBe('1');
    fireEvent.click(screen.getByTestId('go-replies'));
    expect(screen.getByTestId('reset-nonce').textContent).toBe('2');
  });

  it('unmounts Sidebar when navigating from dashboard to focus route', () => {
    // 1. Initial render at /dashboard
    vi.mocked(usePathname).mockReturnValue('/dashboard');
    vi.mocked(useSelectedLayoutSegments).mockReturnValue(['(dashboard)', 'dashboard']);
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
