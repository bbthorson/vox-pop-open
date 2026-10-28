'use client';

import type React from 'react';
import Link from 'next/link';
import { useDashboardTab } from '@/contexts/DashboardTabContext';
import { shouldHandleNavClick } from '@/lib/nav-click';

type DashboardLinkProps = Omit<React.ComponentProps<typeof Link>, 'href'> & {
    /** A dashboard URL, `/?tab=…` plus that tab's selection params. */
    href: string;
};

/**
 * A link to another view of the dashboard — another tab, or another selection
 * in this one — that switches in place.
 *
 * A plain `<Link href="/?tab=relationships">` cannot do this: the pathname
 * stays `/`, so `AppLayout` never re-reads `?tab=` and the old tab stays on
 * screen under the new URL, and the router re-runs the page's server component
 * on the way. This renders the same anchor (so Cmd-click, copy-link and a new
 * tab still work) and hands a plain left-click to `openInDashboard`.
 */
export function DashboardLink({ href, onClick, ...props }: DashboardLinkProps) {
    const { openInDashboard } = useDashboardTab();
    return (
        <Link
            {...props}
            href={href}
            onClick={(e) => {
                onClick?.(e);
                if (!shouldHandleNavClick(e)) return;
                e.preventDefault();
                openInDashboard(href);
            }}
        />
    );
}
