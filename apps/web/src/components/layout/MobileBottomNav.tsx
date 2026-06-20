'use client';

import { motion, useReducedMotion } from 'framer-motion';
import { cn } from '@vox-pop/ui/lib/utils';
import { NAV_ITEMS } from '@/config/navigation';
import { useDashboardTab } from '@/contexts/DashboardTabContext';

/** Light haptic tick on tab tap. No-op where unsupported (desktop, iOS Safari). */
function tapHaptic() {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate(8);
  }
}

export function MobileBottomNav() {
  const { activeTab, switchTab } = useDashboardTab();
  const reduceMotion = useReducedMotion();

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
            onClick={() => {
              tapHaptic();
              switchTab(item.tab);
            }}
            data-testid={`mobile-nav-link-${item.label.toLowerCase()}`}
            className={cn(
              "relative flex flex-col items-center justify-center gap-1 min-w-[64px] h-full transition-colors",
              isActive ? "text-primary" : "text-muted-foreground hover:text-foreground"
            )}
          >
            {/* Sliding active indicator — shared `layoutId` animates it between
                tabs with no manual measurement. Decorative, so aria-hidden. */}
            {isActive && (
              <motion.span
                layoutId="bottomNavIndicator"
                aria-hidden="true"
                className="absolute top-0 h-0.5 w-8 rounded-full bg-primary"
                transition={
                  reduceMotion
                    ? { duration: 0 }
                    : { type: 'spring', stiffness: 500, damping: 35 }
                }
              />
            )}
            <motion.span whileTap={reduceMotion ? undefined : { scale: 0.88 }}>
              <item.icon className={cn("w-6 h-6", isActive && "stroke-[2.5px]")} />
            </motion.span>
            <span className="text-xs font-medium">{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
