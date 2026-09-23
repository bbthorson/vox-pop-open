import { Users, Inbox, Mic } from 'lucide-react';
import { RELATIONSHIPS_TAB_LABEL } from 'shared/types/people';
import type { DashboardTab } from '@/components/features/dashboard/UnifiedDashboardClient';

interface NavItem {
    label: string;
    icon: React.ElementType;
    tab: DashboardTab;
    /**
     * The tab's real, loadable URL. Nav items render as `<Link href>` so the
     * browser can do browser things with them — hover preview, middle-click,
     * Cmd-click, "Open in new tab" — while an onClick interceptor keeps plain
     * left-clicks client-side (S4).
     *
     * These used to be `/dashboard?tab=…` and marked `@deprecated`.
     * `(dashboard)` is a route *group*, so the parentheses are stripped and
     * the dashboard is served at `/` — but following one of those hrefs did
     * still work, via the legacy `/dashboard → /` 307 in `next.config.ts`.
     * Pointing them at `/` directly just skips a redirect hop on every
     * new-tab open; it isn't fixing a broken link.
     */
    href: string;
}

// Order is the lifecycle: Prompts (what you ask) → Inbox (what comes back) →
// Relationships (who's behind them). Inbox is the default landing (see
// AppLayout). The Mic icon for Prompts is a placeholder — adjust to taste.
export const NAV_ITEMS: NavItem[] = [
    {
        label: 'Prompts',
        icon: Mic,
        tab: 'prompts',
        href: '/?tab=prompts',
    },
    {
        label: 'Inbox',
        icon: Inbox,
        tab: 'inbox',
        // Inbox is the default tab, but we still carry `?tab=inbox` so every
        // tab is consistently param-addressable (see AppLayout canonicalization).
        href: '/?tab=inbox',
    },
    {
        label: RELATIONSHIPS_TAB_LABEL,
        icon: Users,
        tab: 'relationships',
        href: '/?tab=relationships',
    },
];
