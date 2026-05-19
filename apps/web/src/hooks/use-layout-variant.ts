'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';

export type LayoutVariant = 'dashboard' | 'focus' | 'public';

/** Routes that look like `/handle` but are actually app pages, not creator profiles. */
const KNOWN_PUBLIC_APP_ROUTES = [
    'login', 'dev-login', 'growth', 'pricing', 'open', 'docs', 'auth', 'api', 'privacy', 'terms',
];

/** Routes that get the minimal-chrome "focus" variant. */
const FOCUS_ROUTE_PREFIXES = ['/prompts/new', '/onboard', '/settings', '/login'];

interface LayoutVariantValue {
    variant: LayoutVariant;
    isDashboard: boolean;
    isFocus: boolean;
    isEmbed: boolean;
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
 * Two-phase pattern for `isEmbed`: server-side `getSearchParam` returns
 * null, so the first render always sees `isEmbed=false`. After mount, a
 * `useEffect` reads the actual param and flips state if needed. This avoids
 * the hydration mismatch that would otherwise cascade through downstream
 * effects (Framer Motion enter-animations, etc.).
 */
export function useLayoutVariant(): LayoutVariantValue {
    const pathname = usePathname();

    const [mode, setMode] = useState<string | null>(null);
    useEffect(() => {
        setMode(getSearchParam('mode'));
    }, [pathname]);
    const isEmbed = mode === 'embed' || mode === 'card';

    const isDashboard = pathname?.startsWith('/dashboard') ?? false;
    const isFocus = FOCUS_ROUTE_PREFIXES.some(prefix => pathname?.startsWith(prefix)) ?? false;
    const variant: LayoutVariant = isDashboard ? 'dashboard' : isFocus ? 'focus' : 'public';

    // Public-page handle extraction:
    //   Prompt page: /@brad/prompt-id or /brad/prompt-id (two segments)
    //   Profile page: /@brad or /brad (one segment, excluding KNOWN_PUBLIC_APP_ROUTES)
    const publicPromptMatch = !isDashboard && !isFocus && pathname
        ? pathname.match(/^\/@([^/]+)\/(.+)$/) || pathname.match(/^\/([^/]+)\/(.+)$/)
        : null;
    const profileSegment = !isDashboard && !isFocus && !publicPromptMatch && pathname
        ? pathname.match(/^\/@?([^/]+)$/)
        : null;
    const publicProfileMatch = profileSegment && !KNOWN_PUBLIC_APP_ROUTES.includes(profileSegment[1])
        ? profileSegment
        : null;
    const publicHandle = publicPromptMatch?.[1] || publicProfileMatch?.[1] || null;

    const isEditorialPublic = variant === 'public' && !!publicHandle;
    const isPublicPromptPage = variant === 'public' && !!publicPromptMatch;

    return {
        variant,
        isDashboard,
        isFocus,
        isEmbed,
        publicHandle,
        isPublicPromptPage,
        isEditorialPublic,
    };
}
