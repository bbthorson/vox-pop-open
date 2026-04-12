'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactNode, useState } from 'react';
import { TIMING } from '@/config/timing';

export default function QueryProvider({ children }: { children: ReactNode }) {
    const [queryClient] = useState(() => new QueryClient({
        defaultOptions: {
            queries: {
                staleTime: TIMING.STALE_TIME.DEFAULT,
                gcTime: 5 * 60 * 1000, // Keep unused data in cache for 5 minutes
                refetchOnWindowFocus: false, // Don't refetch on tab switch (staleTime handles freshness)
                refetchOnReconnect: true, // Refetch when network reconnects
            },
        },
    }));

    return (
        <QueryClientProvider client={queryClient}>
            {children}
        </QueryClientProvider>
    );
}
