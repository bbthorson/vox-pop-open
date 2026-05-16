'use client';

import { createContext, useContext } from 'react';
import type { DashboardTab } from '@/components/features/dashboard/UnifiedDashboardClient';

interface DashboardTabContextValue {
  activeTab: DashboardTab;
  switchTab: (tab: DashboardTab) => void;
}

const DashboardTabContext = createContext<DashboardTabContextValue>({
  activeTab: 'replies',
  switchTab: () => {},
});

export const DashboardTabProvider = DashboardTabContext.Provider;

export function useDashboardTab() {
  return useContext(DashboardTabContext);
}
