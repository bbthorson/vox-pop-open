import type React from 'react';

/**
 * True when a click on an `<a>` should be handled in-app rather than left to
 * the browser.
 *
 * Dashboard tabs are real URLs (`/?tab=…`) but switching between them is
 * client-side state, not a route change — going through Next's router would
 * re-execute the page's server component and refetch the whole dashboard. So
 * the nav renders anchors and intercepts the plain left-click.
 *
 * Everything the browser does better than we do has to keep working, which is
 * the entire point of S4: Cmd/Ctrl-click and shift-click open a new tab or
 * window, alt-click downloads, and an explicit `target` (e.g. `_blank`) means
 * the author asked for browser handling. Those all fall through untouched.
 *
 * Middle-click needs no special case — browsers fire `auxclick`, not `click`,
 * so it never reaches this handler at all.
 */
export function shouldHandleNavClick(
    e: React.MouseEvent<HTMLAnchorElement>,
): boolean {
    if (e.defaultPrevented) return false;
    if (e.button !== 0) return false;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
    const target = e.currentTarget.target;
    if (target && target !== '_self') return false;
    return true;
}
