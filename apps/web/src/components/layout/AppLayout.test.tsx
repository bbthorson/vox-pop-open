import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import AppLayout from './AppLayout';
import { usePathname, useSelectedLayoutSegments } from 'next/navigation';
import React, { useEffect } from 'react';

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

describe('AppLayout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sidebarMountCount = 0;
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
