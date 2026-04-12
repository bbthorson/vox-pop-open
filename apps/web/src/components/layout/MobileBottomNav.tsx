'use client';

import { cn } from '@/lib/utils';
import { NAV_ITEMS } from '@/config/navigation';
import { useDashboardTab } from '@/contexts/DashboardTabContext';

export function MobileBottomNav() {
  const { activeTab, switchTab } = useDashboardTab();

  return (
    <div
      className="flex md:hidden fixed bottom-0 left-0 right-0 h-16 bg-background border-t border-border z-50 px-6 justify-around items-center pb-[env(safe-area-inset-bottom)] box-content"
      data-testid="mobile-nav-container"
    >
      {NAV_ITEMS.map((item) => {
        const isActive = activeTab === item.tab;

        return (
          <button
            key={item.tab}
            type="button"
            aria-current={isActive ? 'page' : undefined}
            onClick={() => switchTab(item.tab)}
            data-testid={`mobile-nav-link-${item.label.toLowerCase()}`}
            className={cn(
              "flex flex-col items-center justify-center gap-1 min-w-[64px] h-full transition-colors",
              isActive ? "text-primary" : "text-muted-foreground hover:text-foreground"
            )}
          >
            <item.icon className={cn("w-6 h-6", isActive && "stroke-[2.5px]")} />
            <span className="text-xs font-medium">{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
