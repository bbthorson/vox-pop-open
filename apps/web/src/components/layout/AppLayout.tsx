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
import { HeaderSearchBar } from '@/components/layout/HeaderSearchBar';
import { DashboardSearchProvider } from '@/contexts/DashboardSearchContext';
import { DashboardTabProvider } from '@/contexts/DashboardTabContext';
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

    // Embed/card mode — when loaded inside the <vox-pop-prompt> widget iframe
    // or as a compact card, strip all chrome and just show content.
    //
    // Two-phase detection to avoid SSR/CSR hydration mismatch:
    //   - SSR has no `window`, so `getSearchParam('mode')` returns null →
    //     isEmbed=false. The server always renders the full-chrome tree.
    //   - First client render must match SSR (isEmbed=false), otherwise React
    //     throws away the hydrated tree and rebuilds from scratch — which
    //     disrupts Framer Motion enter-animations (observed as ReplyDot mic
    //     stalling at opacity ~0.1) and causes a visible render churn.
    //   - After mount, useEffect reads the actual search param and flips
    //     isEmbed if needed. One re-render, no hydration mismatch.
    //   - `pathname` is in the dep array so client-side navigation (e.g.
    //     leaving an embed page while AppLayout stays mounted) re-evaluates
    //     the current URL rather than keeping stale embed state.
    const [mode, setMode] = useState<string | null>(null);
    useEffect(() => {
        setMode(getSearchParam('mode'));
    }, [pathname]);
    const isEmbed = mode === 'embed' || mode === 'card';

    // Determine variant based on path
    const isDashboard = pathname?.startsWith('/dashboard');
    const isFocus = ['/prompts/new', '/onboard', '/settings', '/login'].some(path => pathname?.startsWith(path));
    const variant = isDashboard ? 'dashboard' : isFocus ? 'focus' : 'public';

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
        // Preserve existing URL params (promptId, replyId, person) when switching tabs.
        // Replies is the default tab — strip `?tab=replies` from the URL so
        // the landing URL stays clean.
        const params = new URLSearchParams(window.location.search);
        if (tab !== 'replies') params.set('tab', tab);
        else params.delete('tab');
        const qs = params.toString();
        // Use native history API to update URL without triggering Next.js
        // server-side re-render (router.replace would re-execute the page
        // server component and refetch all data).
        window.history.replaceState(null, '', `/dashboard${qs ? `?${qs}` : ''}`);
    }, []);

    const tabContextValue = useMemo(
        () => ({ activeTab, switchTab }),
        [activeTab, switchTab]
    );

    // Dashboard search state
    const [searchQuery, setSearchQuery] = useState('');
    const searchContextValue = useMemo(
        () => ({ searchQuery, setSearchQuery }),
        [searchQuery]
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

    // Public page detection — extract @handle from URL
    // Prompt page: /@brad/prompt-id or /brad/prompt-id (two segments)
    // Profile page: /@brad or /brad (one segment, excluding known app routes)
    const KNOWN_ROUTES = ['login', 'dev-login', 'growth', 'pricing', 'open', 'docs', 'auth', 'api', 'privacy', 'terms'];
    const publicPromptMatch = !isDashboard && !isFocus && pathname
        ? pathname.match(/^\/@([^/]+)\/(.+)$/) || pathname.match(/^\/([^/]+)\/(.+)$/)
        : null;
    const profileSegment = !isDashboard && !isFocus && !publicPromptMatch && pathname
        ? pathname.match(/^\/@?([^/]+)$/)
        : null;
    const publicProfileMatch = profileSegment && !KNOWN_ROUTES.includes(profileSegment[1])
        ? profileSegment
        : null;
    const publicHandle = publicPromptMatch?.[1] || publicProfileMatch?.[1] || null;

    // Dashboard-specific UI Logic
    const dashboardSearch = (
        <HeaderSearchBar value={searchQuery} onChange={setSearchQuery} />
    );
    const dashboardActions = (
        <div className="hidden md:block">
            <Button size="sm" asChild data-testid="header-new-prompt-button">
                <Link href="/prompts/new">
                    <Plus className="mr-2 h-4 w-4" />
                    New Prompt
                </Link>
            </Button>
        </div>
    );

    // Editorial register — scoped to creator public pages (profile + prompt).
    // Login, marketing, and other (public) routes stay on the workspace register
    // until explicitly migrated. See specs/design-system.md dual-register section.
    const isEditorialPublic = variant === 'public' && !!publicHandle;

    // Public prompt pages (/@handle/promptId) lock to viewport height so the
    // dots + prompt hero scale into available space rather than pushing the
    // footer below the fold. Profile pages (/@handle) scroll normally for
    // their prompt stream, so the strict lock is only for prompt pages.
    const isPublicPromptPage = variant === 'public' && !!publicPromptMatch;

    const mainContent = (
        <Shell
            variant={variant}
            className={cn(
                isDashboard ? 'flex-row' : '',
                isEditorialPublic && 'theme-editorial',
                isPublicPromptPage && 'h-dvh overflow-hidden'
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
                    isPublicPromptPage && "min-h-0"
                )}
            >
                <AppHeader
                    variant={variant}
                    showSettings={isDashboard}
                    search={isDashboard ? dashboardSearch : undefined}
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
                        {!!publicPromptMatch && (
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

                {/* Mobile FAB - New Prompt (above bottom nav) */}
                {isDashboard && (
                    <Link
                        href="/prompts/new"
                        className="md:hidden fixed right-4 bottom-20 z-40 h-14 w-14 rounded-full bg-primary text-primary-foreground shadow-lg flex items-center justify-center active:scale-95 transition-transform"
                        data-testid="mobile-fab-new-prompt"
                        aria-label="New Prompt"
                    >
                        <Plus className="h-6 w-6" />
                    </Link>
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

    // Wrap dashboard in search + tab context providers
    if (isDashboard) {
        return (
            <DashboardSearchProvider value={searchContextValue}>
                <DashboardTabProvider value={tabContextValue}>
                    {mainContent}
                </DashboardTabProvider>
            </DashboardSearchProvider>
        );
    }

    return mainContent;
}
