'use client';

import React, { useMemo, useState, useCallback, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import Shell from '@/components/layout/Shell';
import { AppHeader } from '@/components/layout/AppHeader';
import { AppSidebar } from '@/components/layout/AppSidebar';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';
import AppFooter from '@/components/layout/AppFooter';
import { Button } from '@/components/ui/button';
import { Plus } from 'lucide-react';
import { PublicPromptHeaderHandle, PublicPageHeaderAction } from '@/components/public/PublicPromptHeaderActions';
import { PermissionCheckModal } from '@/components/features/user/PermissionCheckModal';
import { DashboardTabProvider } from '@/contexts/DashboardTabContext';
import { useLayoutVariant } from '@/hooks/use-layout-variant';
import { cn } from '@/lib/utils';
import { APP_CONFIG } from '@/config/app';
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

    // Variant detection, embed mode, public-handle extraction, and editorial
    // theming all live in `useLayoutVariant` — see the hook for the two-phase
    // SSR-safe detection rationale.
    const {
        variant,
        isDashboard,
        isFocus,
        isEmbed,
        isLogin,
        publicHandle,
        isPublicPromptPage,
        isEditorialPublic,
    } = useLayoutVariant();

    // Dashboard tab state — lives here so sidebar + mobile nav can access it.
    // Same two-phase pattern as `mode` above: SSR always sees 'replies' (no
    // window), so we default to 'replies' and let a mount effect mirror the
    // URL's `?tab=` param. Without this, loading `/dashboard?tab=people`
    // directly would hit the same React #418 hydration mismatch that `mode`
    // did. `pathname` in deps keeps the tab in sync on client navigations.
    //
    // `?tab=prompts` is a permanent legacy alias for `?tab=replies` (the
    // Prompts tab retired in phase 6); we rewrite the URL in place so the
    // alias doesn't keep round-tripping on every navigation.
    const [activeTab, setActiveTab] = useState<DashboardTab>('replies');
    // Bumped on every `switchTab` call so tabs reset their open detail + scroll
    // to top when their bottom-nav tab is tapped (including a re-tap of the
    // active tab). See DashboardTabContext for the subscriber contract.
    const [resetNonce, setResetNonce] = useState(0);
    useEffect(() => {
        const t = getSearchParam('tab');
        if (t === 'prompts') {
            const params = new URLSearchParams(window.location.search);
            params.set('tab', 'replies');
            window.history.replaceState(null, '', `/dashboard?${params.toString()}`);
            setActiveTab('replies');
            return;
        }
        setActiveTab(
            t === 'people' ? 'people'
                : t === 'performance' ? 'performance'
                    : 'replies',
        );
    }, [pathname]);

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
        // Replies is the default tab — strip `?tab=replies` from the URL so
        // the landing URL stays clean.
        if (tab !== 'replies') params.set('tab', tab);
        else params.delete('tab');
        const qs = params.toString();
        // Use native history API to update URL without triggering Next.js
        // server-side re-render (router.replace would re-execute the page
        // server component and refetch all data).
        window.history.replaceState(null, '', `/dashboard${qs ? `?${qs}` : ''}`);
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
                isEditorialPublic && 'theme-editorial',
                // Pin login + public prompt pages to exactly one viewport (no scroll).
                (isPublicPromptPage || isLogin) && 'h-dvh overflow-hidden'
            )}
        >
            {/* Sidebar - Only for dashboard */}
            {isDashboard && <AppSidebar />}

            {/* Main Content Area
               On prompt pages, add `min-h-0` so this flex child can shrink
               below its intrinsic content height — the classic flexbox
               min-height:auto gotcha. Without it, the inner column grows to
               header + main + footer natural size (ignoring the parent's
               strict `h-dvh` cap), pushing the footer below the fold even
               with `overflow-hidden` on Shell. */}
            <div
                className={cn(
                    isDashboard ? "flex-1 flex flex-col min-w-0" : "flex-1 flex flex-col",
                    (isPublicPromptPage || isLogin) && "min-h-0"
                )}
            >
                <AppHeader
                    variant={variant}
                    showSettings={isDashboard}
                    center={publicHandle ? <PublicPromptHeaderHandle handle={publicHandle} /> : undefined}
                    actions={
                        isDashboard ? dashboardActions :
                        publicHandle ? <PublicPageHeaderAction /> :
                        undefined
                    }
                    onSettingsClick={isDashboard ? goToSettings : undefined}
                />

                {/* Workspace / Main
                   Dashboard: fixed-height, overflow hidden for the three-pane scroll areas.
                   Public prompt: flex-1 + min-h-0 so children can honor the parent's
                     strict h-dvh constraint (flex-grow alone lets content push past dvh).
                     overflow-hidden keeps the footer pinned even when the hero is
                     taller than the available main space at extreme short viewports
                     (<640px) — content clips symmetrically via justify-center rather
                     than pushing the footer below the fold.
                   Public profile / other: flex-grow, content can scroll. */}
                <main
                    data-testid="layout-main"
                    className={
                        isDashboard
                            ? "flex-1 overflow-hidden relative pb-16 md:pb-0"
                            : isPublicPromptPage
                                ? "flex-1 min-h-0 overflow-hidden flex flex-col items-center justify-center"
                                : isLogin
                                    // Fill the dvh-capped column and clip overflow; FocusCard
                                    // (flex-grow) handles vertical centering of the form itself.
                                    ? "flex-1 min-h-0 overflow-hidden flex flex-col"
                                    : "flex-grow"
                    }
                >
                    {children}
                </main>

                {/* Footer — sibling of AppHeader and <main>, pins to bottom via parent flex-col.
                   - Generic pages: full AppFooter with nav links
                   - Public prompt pages: minimal privacy + copyright footer
                   - Dashboard/focus: no footer */}
                {variant === 'public' && !publicHandle && <AppFooter />}
                {variant === 'public' && publicHandle && (
                    <footer className="shrink-0 w-full max-w-md mx-auto px-4 flex flex-col gap-4">
                        {isPublicPromptPage && (
                            <p className="text-xs text-muted-foreground text-center">
                                Your response is private.
                            </p>
                        )}
                        <div className="pt-4 pb-6 border-t border-border/50 flex flex-col items-center">
                            <p className="text-xs text-muted-foreground/50 text-center">
                                &copy; {new Date().getFullYear()} {APP_CONFIG.NAME}
                            </p>
                        </div>
                    </footer>
                )}

                {/* Mobile Navigation - Only for dashboard */}
                {isDashboard && <MobileBottomNav />}
            </div>

            {/* Global Modals */}
            {isDashboard && <PermissionCheckModal />}
        </Shell>
    );

    // Embed mode — no header, footer, sidebar. Just the content.
    // overflow-hidden prevents scrollbars inside the iframe.
    if (isEmbed) {
        return (
            <Shell variant="public" className="h-dvh overflow-hidden">
                <main className="flex-grow flex items-center justify-center overflow-hidden">{children}</main>
            </Shell>
        );
    }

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
