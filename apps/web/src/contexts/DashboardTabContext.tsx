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
}

const DashboardTabContext = createContext<DashboardTabContextValue>({
  activeTab: 'replies',
  switchTab: () => {},
  resetNonce: 0,
});

export const DashboardTabProvider = DashboardTabContext.Provider;

export function useDashboardTab() {
  return useContext(DashboardTabContext);
}
