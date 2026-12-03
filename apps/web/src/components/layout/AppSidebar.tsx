'use client';

import Image from 'next/image';
import Link from 'next/link';
import { cn } from '@vox-pop/ui/lib/utils';
import { shouldHandleNavClick } from '@/lib/nav-click';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { NAV_ITEMS } from '@/config/navigation';
import { useDashboardTab } from '@/contexts/DashboardTabContext';
import { useNavUnreadCount } from '@/lib/nav-unread-count';
import { NavUnreadBadge, navLabelWithUnread } from './NavUnreadBadge';
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from '@vox-pop/ui/components/ui/tooltip';

/**
 * Sidebar nav content. Icons only at md; icons + labels at lg+.
 * Labels render via a responsive inline span — no JS branching — so the
 * sidebar expands purely via CSS when the viewport grows.
 */
function SidebarContent() {
    const { activeTab, switchTab } = useDashboardTab();
    const unreadCount = useNavUnreadCount();

    return (
        <div className="flex flex-col w-full h-full py-4 px-2 lg:px-3">
            {/* Logo + wordmark */}
            <div
                className="mb-8 flex items-center gap-2 px-2 h-10"
                data-testid="sidebar-logo"
            >
                <Image
                    src="/favicon.svg"
                    alt={APP_CONFIG.NAME}
                    width={36}
                    height={36}
                    className="w-9 h-9 shrink-0"
                />
                <span className="hidden lg:inline font-heading font-bold text-base text-foreground">
                    {APP_CONFIG.NAME}
                </span>
            </div>

            {/* Main nav */}
            <nav aria-label="Primary" className="flex-1 w-full flex flex-col gap-1">
                {NAV_ITEMS.map((item) => {
                    const isActive = activeTab === item.tab;
                    const unread = item.tab === 'inbox' ? unreadCount : 0;

                    // An anchor, not a button (S4): the tabs are real URLs, so
                    // hover-preview, middle-click and Cmd-click have to work.
                    // `prefetch={false}` — we intercept the plain click, so
                    // prefetching an RSC payload we never navigate to is waste.
                    const button = (
                        <Link
                            key={item.tab}
                            href={item.href}
                            prefetch={false}
                            aria-label={navLabelWithUnread(item.label, unread)}
                            aria-current={isActive ? 'page' : undefined}
                            onClick={(e) => {
                                if (!shouldHandleNavClick(e)) return;
                                e.preventDefault();
                                switchTab(item.tab);
                            }}
                            data-testid={`sidebar-nav-link-${item.label.toLowerCase()}`}
                            className={cn(
                                'group relative flex items-center rounded-lg transition-colors duration-150 w-full',
                                // Icon-only at md, icon + label at lg+
                                'justify-center lg:justify-start gap-0 lg:gap-3',
                                'h-10 lg:h-9 px-0 lg:px-3',
                                isActive
                                    ? 'bg-accent/15 text-foreground'
                                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                            )}
                        >
                            {/* Left accent bar — shows only on lg+ when active */}
                            {isActive && (
                                <span
                                    aria-hidden="true"
                                    className="hidden lg:block absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-primary"
                                />
                            )}
                            <item.icon
                                className={cn('w-5 h-5 shrink-0', isActive && 'stroke-[2.25px] text-foreground')}
                            />
                            <span
                                className={cn(
                                    'hidden lg:inline text-sm',
                                    isActive ? 'font-semibold text-foreground' : 'font-medium text-foreground/80'
                                )}
                            >
                                {item.label}
                            </span>
                            {/* Unread replies (S7): on the icon's corner in the
                                64px rail, at the row's end once labels show. */}
                            <NavUnreadBadge
                                count={unread}
                                className="absolute top-0 right-1 lg:static lg:ml-auto"
                            />
                        </Link>
                    );

                    // Tooltip only wraps the button at md (icon-only mode).
                    // At lg+ the label is visible, so no tooltip needed.
                    return (
                        <div key={item.tab} className="lg:contents">
                            <Tooltip>
                                <TooltipTrigger asChild>{button}</TooltipTrigger>
                                <TooltipContent side="right" className="lg:hidden">
                                    {item.label}
                                </TooltipContent>
                            </Tooltip>
                        </div>
                    );
                })}
            </nav>

            {/* Bottom actions — reserved for future profile/org switcher */}
            <div className="mt-auto" />
        </div>
    );
}

/**
 * AppSidebar — persistent dashboard rail.
 *
 * Responsive sizing:
 * - md (768–1023px): 64px icon-only rail, tooltips on hover
 * - lg+ (1024px+): 200px labeled rail with a left-accent bar on active item
 *
 * Hidden entirely on mobile (<md) — mobile uses MobileBottomNav instead.
 */
export function AppSidebar() {
    return (
        <aside
            data-testid="sidebar-container"
            className="hidden md:flex w-16 lg:w-[200px] flex-shrink-0 border-r border-border bg-muted/20 flex-col z-40 h-dvh sticky top-0 left-0 transition-[width] duration-200"
        >
            <SidebarContent />
        </aside>
    );
}
