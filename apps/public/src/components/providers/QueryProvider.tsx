'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';

/**
 * React Query provider for the public capture surface. Standalone copy (not
 * shared from apps/web — see specs/apps-public-split.md § Gotcha 6) with a
 * conservative default staleTime; the public pages mostly read RSC-fetched
 * data, so this client backs the responder reply flow's client-side fetches.
 */
const DEFAULT_STALE_TIME = 30 * 1000; // 30s

export default function QueryProvider({ children }: { children: ReactNode }) {
    const [queryClient] = useState(() => new QueryClient({
        defaultOptions: {
            queries: {
                staleTime: DEFAULT_STALE_TIME,
                gcTime: 5 * 60 * 1000,
                refetchOnWindowFocus: false,
                refetchOnReconnect: true,
            },
        },
    }));

    return (
        <QueryClientProvider client={queryClient}>
            {children}
        </QueryClientProvider>
    );
}
