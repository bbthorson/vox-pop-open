import { Users, Inbox, BarChart3 } from 'lucide-react';
import type { DashboardTab } from '@/components/features/dashboard/UnifiedDashboardClient';

export interface NavItem {
    label: string;
    icon: React.ElementType;
    tab: DashboardTab;
    /** @deprecated Use tab-based navigation via useDashboardTab(). Kept for fallback deep links. */
    href: string;
}

export const NAV_ITEMS: NavItem[] = [
    {
        label: 'Replies',
        icon: Inbox,
        tab: 'replies',
        href: '/dashboard',
    },
    {
        label: 'Performance',
        icon: BarChart3,
        tab: 'performance',
        href: '/dashboard?tab=performance',
    },
    {
        label: 'People',
        icon: Users,
        tab: 'people',
        href: '/dashboard?tab=people',
    },
];
