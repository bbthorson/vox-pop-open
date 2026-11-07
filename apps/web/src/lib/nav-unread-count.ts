import { useSyncExternalStore } from 'react';

/**
 * The unread-reply count the nav chrome shows, carried from inside the
 * authenticated tree to the chrome outside it.
 *
 * Why a store and not a hook call in the nav: `AppSidebar` and
 * `MobileBottomNav` render inside `AppLayout`, which sits ABOVE
 * `AuthenticatedProviders` (see AppLayout's docblock). `useBadgeCounts` there
 * would see the signed-out stub adapter and never fetch. `NotificationManager`
 * already reads the real count inside the scope for the app-icon badge, so it
 * publishes the same number here and the navs subscribe. One poll, one source.
 *
 * A module singleton, like the session adapter: the value survives the
 * route-group remounts that `AuthenticatedProviders` goes through.
 */
let count = 0;
const listeners = new Set<() => void>();

export function setNavUnreadCount(next: number): void {
    const value = Number.isFinite(next) && next > 0 ? Math.floor(next) : 0;
    if (value === count) return;
    count = value;
    listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

const getSnapshot = () => count;
// The server never knows the count; render no badge and let the client fill it.
const getServerSnapshot = () => 0;

/** The current unread count for the nav badge; 0 when signed out or unknown. */
export function useNavUnreadCount(): number {
    return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
