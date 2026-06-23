import { Users, Inbox, Mic } from 'lucide-react';
import type { DashboardTab } from '@/components/features/dashboard/UnifiedDashboardClient';

export interface NavItem {
    label: string;
    icon: React.ElementType;
    tab: DashboardTab;
    /** @deprecated Use tab-based navigation via useDashboardTab(). Kept for fallback deep links. */
    href: string;
}

// Order is the lifecycle: Prompts (what you ask) → Replies (what comes back) →
// Relationships (who's behind them). Replies is the default landing (see
// AppLayout). The Mic icon for Prompts is a placeholder — adjust to taste.
export const NAV_ITEMS: NavItem[] = [
    {
        label: 'Prompts',
        icon: Mic,
        tab: 'prompts',
        href: '/dashboard?tab=prompts',
    },
    {
        label: 'Replies',
        icon: Inbox,
        tab: 'replies',
        // Replies is the default tab, but we still carry `?tab=replies` so every
        // tab is consistently param-addressable (see AppLayout canonicalization).
        href: '/dashboard?tab=replies',
    },
    {
        label: 'Relationships',
        icon: Users,
        tab: 'relationships',
        href: '/dashboard?tab=relationships',
    },
];
