import { focusManager, QueryClient } from '@tanstack/react-query';
import { AppState } from 'react-native';

export const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            staleTime: 30_000, // 30s before refetch
            retry: 2,
            // Off by default. React Native has no window, so "focus" is the app
            // coming to the foreground (wired below) — and most queries here
            // paint from SQLite, which the sync engine's own foreground pass
            // already refreshes. Network-only queries opt back in per query
            // (see `usePeople`).
            refetchOnWindowFocus: false,
        },
    },
});

/**
 * Map React Query's "window focus" onto `AppState` — TanStack's documented React
 * Native recipe. Without it `refetchOnWindowFocus` is inert on device, because
 * the default listener watches `visibilitychange` on a `window` that does not
 * exist, so a query that opts in would still never refresh on foreground.
 */
focusManager.setEventListener((handleFocus) => {
    const subscription = AppState.addEventListener('change', (status) => {
        handleFocus(status === 'active');
    });
    return () => subscription.remove();
});
