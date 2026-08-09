import { usePushNotifications } from '@/hooks/use-push-notifications';

/**
 * Mounts the app-wide push wiring — token reconciliation on sign-in, the
 * rotation listener, the foreground receipt handler, and notification taps.
 *
 * A component rather than a call inside `AppProviders` because the work is a
 * hook, and `AppProviders` is where the tree it needs (auth, React Query) is
 * assembled rather than consumed. Renders nothing.
 *
 * Placed under `AuthProvider` so it can read the session, and under
 * `QueryClientProvider` so a notification can invalidate the inbox. It sits
 * OUTSIDE the `<Stack>` in `app/_layout.tsx` — so it must not touch React
 * Navigation's context (`useNavigation`, `useRootNavigationState`); the
 * imperative `router` it does use queues until the navigator mounts.
 */
export function PushNotificationsGate() {
    usePushNotifications();
    return null;
}
