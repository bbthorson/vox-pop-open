'use client';

import Image from 'next/image';
import { cn } from '@/lib/utils';
import { APP_CONFIG } from '@/config/app';
import { NAV_ITEMS } from '@/config/navigation';
import { useDashboardTab } from '@/contexts/DashboardTabContext';
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "@/components/ui/tooltip"

export function SidebarContent() {
    const { activeTab, switchTab } = useDashboardTab();

    return (
        <div className="flex flex-col items-center w-full h-full py-4">
            {/* Logo / Brand */}
            <div className="mb-8" data-testid="sidebar-logo">
                <Image src="/favicon.svg" alt={APP_CONFIG.NAME} width={40} height={40} className="w-10 h-10" />
            </div>

            {/* Main Nav */}
            <nav className="flex-1 w-full flex flex-col items-center gap-4">
                {NAV_ITEMS.map((item) => {
                    const isActive = activeTab === item.tab;

                    return (
                        <Tooltip key={item.tab}>
                            <TooltipTrigger asChild>
                                <button
                                    type="button"
                                    aria-label={item.label}
                                    aria-current={isActive ? 'page' : undefined}
                                    onClick={() => switchTab(item.tab)}
                                    data-testid={`sidebar-nav-link-${item.label.toLowerCase()}`}
                                    className={cn(
                                        "group flex items-center justify-center p-3 rounded-xl transition-all duration-200",
                                        isActive
                                            ? "bg-primary/10 text-primary"
                                            : "text-muted-foreground hover:bg-muted hover:text-foreground"
                                    )}
                                >
                                    <item.icon className={cn("w-6 h-6", isActive && "stroke-[2.5px]")} />
                                </button>
                            </TooltipTrigger>
                            <TooltipContent side="right">
                                {item.label}
                            </TooltipContent>
                        </Tooltip>
                    );
                })}
            </nav>

            {/* Bottom Actions */}
            <div className="mt-auto flex flex-col items-center gap-4 pb-4">
                {/* Future: Profile link or other utility */}
            </div>
        </div>
    );
}

export function AppSidebar() {
    return (
        <aside
            data-testid="sidebar-container"
            className="hidden md:flex w-16 lg:w-[72px] flex-shrink-0 border-r border-border bg-muted/20 flex-col items-center z-40 h-dvh sticky top-0 left-0"
        >
            <SidebarContent />
        </aside>
    );
}
