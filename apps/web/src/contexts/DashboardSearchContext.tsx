'use client';

import { createContext, useContext } from 'react';

interface DashboardSearchContextValue {
  searchQuery: string;
  setSearchQuery: (query: string) => void;
}

const DashboardSearchContext = createContext<DashboardSearchContextValue>({
  searchQuery: '',
  setSearchQuery: () => {},
});

export const DashboardSearchProvider = DashboardSearchContext.Provider;

export function useDashboardSearch() {
  return useContext(DashboardSearchContext);
}
