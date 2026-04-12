import { MessageSquare, Users } from 'lucide-react';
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
        label: 'Prompts',
        icon: MessageSquare,
        tab: 'prompts',
        href: '/dashboard',
    },
    {
        label: 'People',
        icon: Users,
        tab: 'people',
        href: '/dashboard?tab=people',
    },
];
