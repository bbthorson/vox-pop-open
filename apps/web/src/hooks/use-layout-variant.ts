'use client';

import { useEffect, useState } from 'react';
import { useSelectedLayoutSegments } from 'next/navigation';

export type LayoutVariant = 'dashboard' | 'focus' | 'public';

/**
 * Route-group folder names (Next.js App Router). These are the first segment
 * returned by `useSelectedLayoutSegments()` and map 1:1 to the layouts under
 * `apps/web/src/app/`. Variant is derived from group membership rather than a
 * hand-maintained path-prefix list, so moving a page between groups updates
 * its chrome automatically.
 */
const GROUP = {
    dashboard: '(dashboard)',
    focus: '(focus)',
    public: '(public)',
    marketing: '(marketing)',
} as const;

/**
 * Static pages that live in the `(public)` group alongside the dynamic
 * `[handle]` route. Next routes these to their static folders, so a handle
 * literally named e.g. "login" is unreachable — which is exactly why we can
 * treat "second segment is one of these" as "not a creator handle". This is
 * the inherent set of non-handle public pages, not a chrome config.
 */
const PUBLIC_STATIC_ROUTES = ['login', 'dev-login', 'complete-atproto-login'];

interface LayoutVariantValue {
    variant: LayoutVariant;
    isDashboard: boolean;
    isFocus: boolean;
    isEmbed: boolean;
    isLogin: boolean;
    publicHandle: string | null;
    isPublicPromptPage: boolean;
    isEditorialPublic: boolean;
}

/**
 * Read a search param without `useSearchParams()` to avoid the Suspense
 * boundary requirement that remounts the AppLayout tree when params resolve
 * client-side. Returns null on SSR.
 */
function getSearchParam(name: string): string | null {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get(name);
}

/**
 * Layout variant detection extracted from `AppLayout`. Returns the variant
 * label plus a handful of derived flags that callers commonly need (whether
 * we're on an embed page, what the creator handle is on public pages,
 * whether the editorial theme should apply).
 *
 * Chrome is keyed off the active route *group* via `useSelectedLayoutSegments()`
 * — which includes route-group folders like `(focus)` in its output and
 * resolves correctly during SSR, so there's no flash and no path-prefix list to
 * keep in sync with the route tree. `AppLayout` is rendered inside the root
 * layout, so `segments[0]` is the matched route group and `segments[1]` is the
 * page (or dynamic `[handle]` value) within it.
 *
 * Two-phase pattern for `isEmbed`: server-side `getSearchParam` returns
 * null, so the first render always sees `isEmbed=false`. After mount, a
 * `useEffect` reads the actual param and flips state if needed. This avoids
 * the hydration mismatch that would otherwise cascade through downstream
 * effects (Framer Motion enter-animations, etc.).
 */
export function useLayoutVariant(): LayoutVariantValue {
    const segments = useSelectedLayoutSegments();
    const group = segments[0] ?? null;
    const sub = segments[1] ?? null;

    // Re-read the `?mode=` search param whenever the route changes. `segments`
    // is a fresh array each render, so key the effect off a stable string.
    const routeKey = segments.join('/');
    const [mode, setMode] = useState<string | null>(null);
    useEffect(() => {
        setMode(getSearchParam('mode'));
    }, [routeKey]);
    const isEmbed = mode === 'embed' || mode === 'card';

    const isDashboard = group === GROUP.dashboard;

    // The auth entry pages (`/login`, `/dev-login`, `/complete-atproto-login`)
    // live in `(public)` — they must NOT require a session — but wear the
    // minimal-chrome focus look and pin to one viewport (`isLogin` → h-dvh in
    // AppLayout). This is the one place auth-boundary (route group) and visual
    // treatment legitimately diverge. All three share the same minimalist shell
    // (`AuthPageLayout`), so they're classified together off the static-route
    // list rather than just `/login`.
    const isLogin = group === GROUP.public && !!sub && PUBLIC_STATIC_ROUTES.includes(sub);
    const isFocus = group === GROUP.focus || isLogin;

    const variant: LayoutVariant = isDashboard ? 'dashboard' : isFocus ? 'focus' : 'public';

    // Creator pages live under `(public)/[handle]` and
    // `(public)/[handle]/[promptId]`. The dynamic `[handle]` segment only
    // matches values Next didn't route to a static `(public)` page, so the
    // static-route guard is all that's needed to tell a profile from /login.
    // `[handle]` carries the raw URL value (`@brad` or `brad`); strip the `@`.
    const isHandlePage =
        group === GROUP.public && !!sub && !PUBLIC_STATIC_ROUTES.includes(sub);
    const publicHandle = isHandlePage ? sub.replace(/^@/, '') : null;

    const isPublicPromptPage = isHandlePage && !!segments[2];
    const isEditorialPublic = variant === 'public' && !!publicHandle;

    return {
        variant,
        isDashboard,
        isFocus,
        isEmbed,
        isLogin,
        publicHandle,
        isPublicPromptPage,
        isEditorialPublic,
    };
}
