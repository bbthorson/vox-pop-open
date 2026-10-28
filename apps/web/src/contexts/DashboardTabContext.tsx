'use client';

import { createContext, useContext } from 'react';
import type { DashboardTab } from '@/components/features/dashboard/UnifiedDashboardClient';

interface DashboardTabContextValue {
  activeTab: DashboardTab;
  switchTab: (tab: DashboardTab) => void;
  /**
   * Monotonic counter bumped on every `switchTab` call — including re-taps of
   * the already-active tab. Tabs subscribe to it to reset their own detail
   * selection and scroll their list to the top, so tapping a bottom-nav tab
   * always lands on that tab's list (never a stale detail pane). See
   * `useUrlSyncedSelection`'s `resetSilently` and the nonce effects in
   * RepliesTab / PeopleClient.
   */
  resetNonce: number;
  /**
   * Open a dashboard URL (`/?tab=…&replyId=…`) in place: push it as a history
   * entry and have the shell and every tab re-read it, exactly as they do on
   * Back/Forward. For in-content links that cross tabs ("View in
   * Relationships"); a plain `<Link>` there changed the URL but left the old
   * tab on screen. Use `DashboardLink` rather than calling this directly.
   */
  openInDashboard: (href: string) => void;
}

const DashboardTabContext = createContext<DashboardTabContextValue>({
  activeTab: 'inbox',
  switchTab: () => {},
  resetNonce: 0,
  openInDashboard: () => {},
});

export const DashboardTabProvider = DashboardTabContext.Provider;

export function useDashboardTab() {
  return useContext(DashboardTabContext);
}
