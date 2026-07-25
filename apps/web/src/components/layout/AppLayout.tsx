'use client';

import React, { useMemo, useState, useCallback, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import Shell from '@/components/layout/Shell';
import { AppHeader } from '@/components/layout/AppHeader';
import { AppSidebar } from '@/components/layout/AppSidebar';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Plus } from 'lucide-react';
import { DashboardTabProvider } from '@/contexts/DashboardTabContext';
import { useLayoutVariant } from '@/hooks/use-layout-variant';
import { cn } from '@vox-pop/ui/lib/utils';
import type { DashboardTab } from '@/components/features/dashboard/UnifiedDashboardClient';

/**
 * Client-side layout wrapper that persists across route changes.
 * Handles layout variants (dashboard, focus, public) based on the current path.
 *
 * This allows the shell/header/sidebar to remain mounted when navigating
 * between different route groups, preventing unnecessary re-renders.
 *
 * "New Prompt" and "Settings" buttons navigate to dedicated focus-group
 * pages (`/prompts/new`, `/settings`) rather than opening sheet overlays.
 * The previous overlay design relied on `authenticatedApi` from `useAuth()`
 * here in AppLayout, but AppLayout is mounted *above* `FirebaseAuthProvider`
 * (which lives in the route-group layouts to keep anonymous routes lean —
 * see PR #397). That mismatch meant the overlay's data fetch always saw
 * the stub auth context and threw "Not authenticated". Routing to the
 * dedicated pages keeps auth fetches inside the auth-providing tree.
 */
/**
 * Read a search param from the URL without useSearchParams().
 * This avoids the Suspense boundary requirement that causes the entire
 * AppLayout tree (and all children) to remount when params resolve client-side.
 */
function getSearchParam(name: string): string | null {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get(name);
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
    const pathname = usePathname();
    const router = useRouter();

    // Variant detection lives in `useLayoutVariant` — keyed off the active
    // route group. Post apps/public split, the inbox only has dashboard, focus,
    // and the (auth) login pages.
    const {
        variant,
        isDashboard,
        isLogin,
    } = useLayoutVariant();

    // Dashboard tab state — lives here so sidebar + mobile nav can access it.
    // Same two-phase pattern as `mode` above: SSR always sees 'replies' (no
    // window), so we default to 'replies' and let a mount effect mirror the
    // URL's `?tab=` param. Without this, loading `/dashboard?tab=relationships`
    // directly would hit the same React #418 hydration mismatch that `mode`
    // did. `pathname` in deps keeps the tab in sync on client navigations.
    //
    // The mount effect also canonicalizes the URL (always writes the active
    // `?tab=`) and resolves legacy aliases (`performance`→`prompts`,
    // `people`→`relationships`) in place, so old links self-heal and don't
    // keep round-tripping on every navigation.
    const [activeTab, setActiveTab] = useState<DashboardTab>('replies');
    // Bumped on every `switchTab` call so tabs reset their open detail + scroll
    // to top when their bottom-nav tab is tapped (including a re-tap of the
    // active tab). See DashboardTabContext for the subscriber contract.
    const [resetNonce, setResetNonce] = useState(0);
    useEffect(() => {
        // Dashboard-only. AppLayout is mounted in the ROOT layout, so without
        // this guard the canonicalization below runs on every route and
        // rewrites the URL of the focus/auth pages to `/?tab=replies` — the
        // address bar would read `/` on /settings, /prompts/new, /onboard and
        // /login, breaking refresh, bookmarking, and (on /login) the
        // `?redirect=` hand-off.
        if (!isDashboard) return;
        const t = getSearchParam('tab');
        // Resolve the URL param to a canonical tab, honoring legacy aliases:
        //   `performance` → `prompts`      (the tab was renamed; it lists prompts)
        //   `people`      → `relationships`(renamed)
        // so old bookmarks/links still land on the right tab (and self-heal via
        // the canonicalization rewrite below). Anything unknown falls to replies.
        const resolved: DashboardTab =
            (t === 'relationships' || t === 'people') ? 'relationships'
                : (t === 'prompts' || t === 'performance') ? 'prompts'
                    : 'replies'; // covers undefined, 'replies', and any invalid value
        setActiveTab(resolved);
        // Always reflect the active tab in the URL — including the default
        // (replies) and the bare `/dashboard` landing — so every tab is a
        // consistent, shareable, back-button-able URL (#4). Only rewrite when
        // the param isn't already canonical, to avoid a redundant history entry.
        if (t !== resolved) {
            const params = new URLSearchParams(window.location.search);
            params.set('tab', resolved);
            window.history.replaceState(null, '', `/?${params.toString()}`);
        }
    }, [pathname, isDashboard]);

    const switchTab = useCallback((tab: DashboardTab) => {
        setActiveTab(tab);
        // Bump the reset nonce so the target tab clears any open detail and
        // scrolls its list to top. Fires even when `tab === activeTab` (re-tap),
        // so tapping the current tab also resets to the list.
        setResetNonce((n) => n + 1);
        // Drop selection params so the URL matches the reset-to-list state.
        // The tab's own selection state is cleared via the nonce effect (which
        // uses `resetSilently` to avoid re-writing the URL we just cleaned).
        const params = new URLSearchParams(window.location.search);
        params.delete('replyId');
        params.delete('person');
        // Always carry the active tab in the URL, including the default
        // (replies), so the param is present consistently across every tab (#4).
        params.set('tab', tab);
        const qs = params.toString();
        // Use native history API to update URL without triggering Next.js
        // server-side re-render (router.replace would re-execute the page
        // server component and refetch all data).
        window.history.replaceState(null, '', `/?${qs}`);
    }, []);

    const tabContextValue = useMemo(
        () => ({ activeTab, switchTab, resetNonce }),
        [activeTab, switchTab, resetNonce]
    );

    // =========================================================================
    // Header-action navigation: dedicated pages instead of sheet overlays.
    //
    // `goToSettings` is a callback (passed through AppHeader.onSettingsClick),
    // so it stays as router.push. The "New Prompt" entries are direct anchors,
    // so they render as <Link> via the Button/asChild pattern — preserves
    // middle-click, target=_blank, and URL-on-hover.
    // =========================================================================
    const goToSettings = useCallback(() => router.push('/settings'), [router]);

    // Dashboard-specific UI Logic.
    // The "+ New Prompt" action is the appbar-level primary CTA on every
    // dashboard breakpoint — icon-only on mobile, icon + label on desktop.
    // The previously-separate bottom-right FAB was retired in favor of this
    // single, always-visible button to the left of the settings icon.
    const dashboardActions = (
        <Button size="sm" asChild data-testid="header-new-prompt-button" aria-label="New Prompt">
            <Link href="/prompts/new">
                <Plus className="h-4 w-4 md:mr-2" />
                <span className="hidden md:inline">New Prompt</span>
            </Link>
        </Button>
    );

    const mainContent = (
        <Shell
            variant={variant}
            className={cn(
                isDashboard ? 'flex-row' : '',
                // Pin login pages to exactly one viewport (no scroll).
                isLogin && 'h-dvh overflow-hidden'
            )}
        >
            {/* Sidebar - Only for dashboard */}
            {isDashboard && <AppSidebar />}

            {/* Main Content Area
               On login pages, add `min-h-0` so this flex child can shrink
               below its intrinsic content height — the classic flexbox
               min-height:auto gotcha — and honor the parent's strict `h-dvh`
               cap. */}
            <div
                className={cn(
                    isDashboard ? "flex-1 flex flex-col min-w-0" : "flex-1 flex flex-col",
                    isLogin && "min-h-0"
                )}
            >
                <AppHeader
                    variant={variant}
                    showSettings={isDashboard}
                    actions={isDashboard ? dashboardActions : undefined}
                    onSettingsClick={isDashboard ? goToSettings : undefined}
                />

                {/* Workspace / Main
                   Dashboard: fixed-height, overflow hidden for the three-pane scroll areas.
                   Login: flex-1 + min-h-0 so FocusCard honors the parent's strict h-dvh
                     constraint; overflow clipped.
                   Other focus pages: flex-grow, content can scroll. */}
                <main
                    data-testid="layout-main"
                    className={
                        isDashboard
                            ? "flex-1 overflow-hidden relative pb-16 md:pb-0"
                            : isLogin
                                // Fill the dvh-capped column and clip overflow; FocusCard
                                // (flex-grow) handles vertical centering of the form itself.
                                ? "flex-1 min-h-0 overflow-hidden flex flex-col"
                                : "flex-grow"
                    }
                >
                    {children}
                </main>

                {/* Mobile Navigation - Only for dashboard */}
                {isDashboard && <MobileBottomNav />}
            </div>
        </Shell>
    );

    // Wrap dashboard in tab context provider
    if (isDashboard) {
        return (
            <DashboardTabProvider value={tabContextValue}>
                {mainContent}
            </DashboardTabProvider>
        );
    }

    return mainContent;
}
