'use client';

import Link from 'next/link';
import { motion, useReducedMotion } from 'framer-motion';
import { cn } from '@vox-pop/ui/lib/utils';
import { NAV_ITEMS } from '@/config/navigation';
import { useDashboardTab } from '@/contexts/DashboardTabContext';
import { shouldHandleNavClick } from '@/lib/nav-click';
import { useNavUnreadCount } from '@/lib/nav-unread-count';
import { NavUnreadBadge, navLabelWithUnread } from './NavUnreadBadge';

/** Light haptic tick on tab tap. No-op where unsupported (desktop, iOS Safari). */
function tapHaptic() {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate(8);
  }
}

export function MobileBottomNav() {
  const { activeTab, switchTab } = useDashboardTab();
  const reduceMotion = useReducedMotion();
  const unreadCount = useNavUnreadCount();

  return (
    <div
      // Height is `--mobile-nav-height` (4rem + the home-indicator inset) with
      // default border-box sizing, so the inset padding is carved out of that
      // total rather than added to it. The nav's whole footprint is therefore
      // the variable, which is exactly what AppLayout's <main> reserves; the
      // button row is the remaining 4rem less the 1px top border (63px), well
      // clear of the 44px minimum tap target. Don't reintroduce `box-content`
      // here — content-box is what made the nav and <main> disagree (S2).
      //
      // `z-40` is the sidebar tier per `specs/design-system.md` §6 — this nav is
      // the mobile counterpart of `AppSidebar` (also `z-40`), and the two are
      // mutually exclusive at the `md` breakpoint. It was `z-50` (S5), which is
      // the modal tier: it tied with every sheet, dialog and dropdown overlay,
      // so stacking fell through to DOM order and the nav could paint over them.
      className="flex md:hidden fixed bottom-0 left-0 right-0 h-[var(--mobile-nav-height)] bg-background border-t border-border z-40 px-6 justify-around items-center pb-[env(safe-area-inset-bottom)]"
      data-testid="mobile-nav-container"
    >
      {NAV_ITEMS.map((item) => {
        const isActive = activeTab === item.tab;
        const unread = item.tab === 'inbox' ? unreadCount : 0;

        return (
          // An anchor, not a button (S4): the tabs are real URLs, so long-press
          // "Open in new tab" and Cmd-click have to work. `prefetch={false}`
          // because we intercept the plain click anyway — prefetching the RSC
          // payload for a route we never actually navigate to is pure waste.
          <Link
            key={item.tab}
            href={item.href}
            prefetch={false}
            aria-current={isActive ? 'page' : undefined}
            // The badge is aria-hidden; the count is announced here, as words.
            aria-label={unread > 0 ? navLabelWithUnread(item.label, unread) : undefined}
            onClick={(e) => {
              if (!shouldHandleNavClick(e)) return;
              e.preventDefault();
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
            <motion.span className="relative" whileTap={reduceMotion ? undefined : { scale: 0.88 }}>
              <item.icon className={cn("w-6 h-6", isActive && "stroke-[2.5px]")} />
              {/* Unread replies (S7), on the icon's corner. */}
              <NavUnreadBadge count={unread} className="absolute -top-1.5 left-4" />
            </motion.span>
            <span className="text-xs font-medium">{item.label}</span>
          </Link>
        );
      })}
    </div>
  );
}
