'use client';

import { useSelectedLayoutSegments } from 'next/navigation';

type LayoutVariant = 'dashboard' | 'focus';

/**
 * Route-group folder names (Next.js App Router). These are the first segment
 * returned by `useSelectedLayoutSegments()` and map 1:1 to the layouts under
 * `apps/web/src/app/`. Variant is derived from group membership rather than a
 * hand-maintained path-prefix list, so moving a page between groups updates
 * its chrome automatically.
 *
 * Post apps/public split (specs/apps-public-split.md): apps/web is the inbox
 * only. The `(public)` creator profile/prompt surface moved to apps/public, so
 * the variants here collapse to dashboard + focus. `(auth)` (login/dev-login/
 * dev-login) is a minimal-chrome focus group pinned to one
 * viewport.
 */
const GROUP = {
    dashboard: '(dashboard)',
    focus: '(focus)',
    auth: '(auth)',
    admin: '(admin)',
} as const;

interface LayoutVariantValue {
    variant: LayoutVariant;
    isDashboard: boolean;
    isFocus: boolean;
    isLogin: boolean;
    isAdmin: boolean;
}

/**
 * Layout variant detection extracted from `AppLayout`. Chrome is keyed off the
 * active route *group* via `useSelectedLayoutSegments()` — which includes
 * route-group folders like `(focus)` in its output and resolves correctly
 * during SSR, so there's no flash and no path-prefix list to keep in sync with
 * the route tree. `AppLayout` is rendered inside the root layout, so
 * `segments[0]` is the matched route group.
 */
export function useLayoutVariant(): LayoutVariantValue {
    const segments = useSelectedLayoutSegments();
    const group = segments[0] ?? null;

    const isDashboard = group === GROUP.dashboard;

    // The operator console (`specs/admin-dashboard.md` § 9) owns its own chrome
    // end to end, so `AppLayout` renders nothing around it. Without this it
    // would fall through to `focus` and inherit the Vox Pop header — which
    // looks like the creator dashboard, which is precisely the confusion the
    // console's warning strip exists to prevent. A route group that must NOT
    // look like the product cannot be served by "whatever the default is".
    const isAdmin = group === GROUP.admin;

    // The auth entry pages (`/login`, `/dev-login`)
    // live in their own `(auth)` group — they must NOT require a session — but
    // wear the minimal-chrome focus look and pin to one viewport (`isLogin` →
    // h-dvh in AppLayout). The whole group is login-like, so membership is all
    // we need.
    const isLogin = group === GROUP.auth;
    const isFocus = group === GROUP.focus || isLogin;

    // No `admin` member, deliberately. `variant` names which *shell* to draw,
    // and the console draws none — `AppLayout` returns its children bare. A
    // third variant would be a value every consumer had to handle for a shell
    // that is never rendered.
    const variant: LayoutVariant = isDashboard ? 'dashboard' : 'focus';

    return {
        variant,
        isDashboard,
        isFocus,
        isLogin,
        isAdmin,
    };
}
