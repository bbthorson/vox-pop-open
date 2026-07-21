import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            staleTime: 30_000, // 30s before refetch
            retry: 2,
            refetchOnWindowFocus: false, // RN doesn't have window focus
        },
    },
});
