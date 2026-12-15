'use client';

import React, { useMemo, useState, useCallback, useEffect, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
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
 * here in AppLayout, but AppLayout is mounted *above* `AuthenticatedProviders`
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

/**
 * Resolve a raw `?tab=` value to a canonical tab, honoring legacy aliases:
 *   `performance` → `prompts`       (the tab was renamed; it lists prompts)
 *   `people`      → `relationships` (renamed)
 *   `replies`     → `inbox`         (renamed; matches apps/mobile's vocabulary)
 * so old bookmarks and links still land on the right tab. Anything unknown —
 * including `undefined` — falls back to inbox, the default landing.
 */
function resolveTab(raw: string | null): DashboardTab {
    if (raw === 'relationships' || raw === 'people') return 'relationships';
    if (raw === 'prompts' || raw === 'performance') return 'prompts';
    return 'inbox';
}

/** No subscription: switching orgs is a hard navigation, so `?org=` never changes under a mounted page. */
const subscribeNever = () => () => {};

export default function AppLayout({ children }: { children: React.ReactNode }) {
    const pathname = usePathname();

    // In an org context (`?org=`), a new prompt defaults to posting as that org.
    // The server snapshot is the plain path, so the server render and hydration
    // agree; the client snapshot then reads the URL, like `?tab=` below.
    const newPromptHref = useSyncExternalStore(
        subscribeNever,
        () => {
            const org = getSearchParam('org');
            return org ? `/prompts/new?org=${encodeURIComponent(org)}` : '/prompts/new';
        },
        () => '/prompts/new',
    );

    // Variant detection lives in `useLayoutVariant` — keyed off the active
    // route group. Post apps/public split, the inbox only has dashboard, focus,
    // and the (auth) login pages.
    const {
        variant,
        isDashboard,
        isLogin,
        isAdmin,
    } = useLayoutVariant();

    // Dashboard tab state — lives here so sidebar + mobile nav can access it.
    // Same two-phase pattern as `mode` above: SSR always sees 'inbox' (no
    // window), so we default to 'inbox' and let a mount effect mirror the
    // URL's `?tab=` param. Without this, loading `/dashboard?tab=relationships`
    // directly would hit the same React #418 hydration mismatch that `mode`
    // did. `pathname` in deps keeps the tab in sync on client navigations.
    //
    // The mount effect also canonicalizes the URL (always writes the active
    // `?tab=`) and resolves legacy aliases (`performance`→`prompts`,
    // `people`→`relationships`, `replies`→`inbox`) in place, so old links
    // self-heal and don't keep round-tripping on every navigation.
    const [activeTab, setActiveTab] = useState<DashboardTab>('inbox');
    // Bumped on every `switchTab` call so tabs reset their open detail + scroll
    // to top when their bottom-nav tab is tapped (including a re-tap of the
    // active tab). See DashboardTabContext for the subscriber contract.
    const [resetNonce, setResetNonce] = useState(0);
    useEffect(() => {
        // Dashboard-only. AppLayout is mounted in the ROOT layout, so without
        // this guard the canonicalization below runs on every route and
        // rewrites the URL of the focus/auth pages to `/?tab=inbox` — the
        // address bar would read `/` on /settings, /prompts/new, /onboard and
        // /login, breaking refresh, bookmarking, and (on /login) the
        // `?redirect=` hand-off.
        if (!isDashboard) return;
        const t = getSearchParam('tab');
        const resolved = resolveTab(t);
        // The tab lives in the browser URL, which the server render cannot see,
        // so it is read after hydration rather than as initial state (which
        // would mismatch); `switchTab` writes the same state afterwards.
        // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing from window.location after hydration
        setActiveTab(resolved);
        // Always reflect the active tab in the URL — including the default
        // (inbox) and the bare `/` landing — so every tab is a consistent,
        // shareable URL. `replaceState` is right here specifically: this is
        // canonicalization of the entry the user already landed on, not a
        // navigation, so it must not add a history entry (a Back that returned
        // to the pre-canonical URL would just re-canonicalize, trapping the
        // user). Only rewrite when the param isn't already canonical.
        if (t !== resolved) {
            const params = new URLSearchParams(window.location.search);
            params.set('tab', resolved);
            window.history.replaceState(null, '', `/?${params.toString()}`);
        }
    }, [pathname, isDashboard]);

    // Back/forward between tabs. The mount effect above only re-runs on
    // `pathname`, which doesn't change when history moves within `/`, so
    // without this a Back that restored `?tab=inbox` would leave the
    // Relationships tab rendered against an Inbox URL.
    useEffect(() => {
        if (!isDashboard) return;
        const onPopState = () => setActiveTab(resolveTab(getSearchParam('tab')));
        window.addEventListener('popstate', onPopState);
        return () => window.removeEventListener('popstate', onPopState);
    }, [isDashboard]);

    const switchTab = useCallback((tab: DashboardTab) => {
        // Compare against the URL, not React state: what decides push-vs-replace
        // is whether this would create a history entry distinct from the current
        // one, and the URL *is* the current entry. Reading state here would also
        // mean either a stale closure or a non-stable `switchTab` identity.
        const isSameTab = resolveTab(getSearchParam('tab')) === tab;

        setActiveTab(tab);
        // Bump the reset nonce so the target tab clears any open detail, drops
        // its search query, and scrolls its list to top. Fires even when
        // `tab === activeTab` (re-tap), so tapping the current tab also resets.
        setResetNonce((n) => n + 1);
        // Drop per-tab view params so the URL matches the reset-to-list state.
        // The tab's own state is cleared via the nonce effect (which uses
        // `resetSilently` to avoid re-writing the URL we just cleaned).
        const params = new URLSearchParams(window.location.search);
        params.delete('replyId');
        params.delete('person');
        params.delete('q');
        // `promptId` is the Prompts tab's selection, exactly as `replyId` is the
        // Inbox's and `person` is Relationships'. It has to be dropped for the
        // same reason they are — and specifically because the Inbox ALSO reads
        // it, as its prompt *filter*. Leaving it behind meant the post-publish
        // landing (`/?tab=prompts&promptId=<new>&share=1`) silently handed the
        // Inbox a filter pinned to a brand-new prompt, so tapping Inbox showed
        // an empty feed and every real reply looked lost.
        params.delete('promptId');
        // The Relationships drill-in into a person's own prompts
        // (`usePersonDrillIn`). Tab-scoped like `person`, and left behind they
        // would reopen that drill-in the next time any person is selected.
        // `theirPromptId` is named apart from `promptId` precisely so the Inbox
        // filter above never picks it up.
        params.delete('view');
        params.delete('theirPromptId');
        // The post-publish share signal is one-shot and belongs to the prompt
        // that was just created — a deliberate tab tap has moved on from it.
        params.delete('share');
        // Always carry the active tab in the URL, including the default
        // (inbox), so the param is present consistently across every tab.
        params.set('tab', tab);
        const qs = params.toString();
        // Native history API rather than the Next router: `router.push` would
        // re-execute the page's server component and refetch the whole
        // dashboard, when all that changed is which client tab is rendered.
        //
        // push vs replace (R8): a *different* tab is a navigation the user
        // should be able to undo, so it pushes. A re-tap of the already-active
        // tab is a reset-to-list of the view they're already on — pushing
        // there would stack duplicate entries and make Back appear dead, so it
        // replaces. This is also what makes the filter/selection `popstate`
        // listeners downstream meaningful: until tab switches pushed, no UI
        // action ever put a differing view state into history.
        if (isSameTab) {
            window.history.replaceState(null, '', `/?${qs}`);
        } else {
            window.history.pushState(null, '', `/?${qs}`);
        }
    }, []);

    // In-content links across tabs. Every piece of dashboard state that lives
    // in the URL (this tab, each tab's selection, the Inbox filters, the
    // Relationships drill-in) already re-reads it on `popstate`, so pushing
    // the entry and replaying that event lands the whole dashboard on the
    // linked view — without the Next router, which would re-run the page's
    // server component for what is a client-side tab change (as `switchTab`).
    const openInDashboard = useCallback((href: string) => {
        window.history.pushState(null, '', href);
        window.dispatchEvent(new PopStateEvent('popstate'));
    }, []);

    const tabContextValue = useMemo(
        () => ({ activeTab, switchTab, resetNonce, openInDashboard }),
        [activeTab, switchTab, resetNonce, openInDashboard]
    );

    // The operator console renders bare. Its own layout supplies the shell, the
    // header, and the warning strip (`specs/admin-dashboard.md` § 9) — wrapping
    // it in the product's chrome would put the Vox Pop header above a screen
    // showing someone else's data, which is the exact confusion the strip is
    // there to prevent.
    //
    // Placed after the last hook and before the shell is built, so none of the
    // dashboard chrome below is even constructed for an admin route.
    if (isAdmin) {
        return <>{children}</>;
    }

    // Dashboard-specific UI Logic.
    // The "+ New Prompt" action is the appbar-level primary CTA on every
    // dashboard breakpoint — icon-only on mobile, icon + label on desktop.
    // The previously-separate bottom-right FAB was retired in favor of this
    // single, always-visible button to the left of the settings icon.
    const dashboardActions = (
        <Button size="sm" asChild data-testid="header-new-prompt-button" aria-label="New prompt">
            <Link href={newPromptHref}>
                <Plus className="h-4 w-4 md:mr-2" />
                <span className="hidden md:inline">New prompt</span>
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
            <a
                href="#main-content"
                className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[60] focus:px-4 focus:py-2 focus:bg-primary focus:text-primary-foreground focus:rounded-md focus:shadow-lg focus:outline-hidden focus:ring-2 focus:ring-ring"
            >
                Skip to main content
            </a>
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
                />

                {/* Workspace / Main
                   Dashboard: fixed-height, overflow hidden for the three-pane scroll areas.
                   Login: flex-1 + min-h-0 so FocusCard honors the parent's strict h-dvh
                     constraint; overflow clipped.
                   Other focus pages: grow, content can scroll. */}
                <main
                    id="main-content"
                    tabIndex={-1}
                    data-testid="layout-main"
                    className={
                        isDashboard
                            // Bottom padding clears MobileBottomNav, which is
                            // fixed and would otherwise cover the last list row.
                            // Same variable the nav sizes itself with (S2).
                            ? "flex-1 overflow-hidden relative pb-[var(--mobile-nav-height)] md:pb-0 outline-hidden"
                            : isLogin
                                // Fill the dvh-capped column and clip overflow; FocusCard
                                // (grow) handles vertical centering of the form itself.
                                ? "flex-1 min-h-0 overflow-hidden flex flex-col outline-hidden"
                                : "grow outline-hidden"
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
