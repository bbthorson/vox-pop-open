import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useAuth } from '@/auth/AuthContext';
import { flushOutbox } from '@/sync/engine';

/**
 * Keep the outbox moving.
 *
 * Every write kicks its own flush (`services/people.ts`), which covers the case
 * where the device is online at the moment of the edit. This covers the case the
 * kick cannot: the write was made offline, or in a dead spot, or the app was
 * killed with rows still queued. Without a trigger of this kind the queue is a
 * write-behind buffer with nothing behind it, and an offline edit would sit in
 * SQLite until the user happened to make another one.
 *
 * **Foreground, not an interval or a connectivity listener.** Coming back to the
 * app is the moment a stale queue matters and the moment a network is most likely
 * to be there; a timer would spend battery re-attempting rows nobody is waiting
 * for. A real connectivity subscription (`@react-native-community/netinfo`) would
 * be tighter and is the natural upgrade — it is a dependency this app does not
 * have yet, and `flushOutbox` is idempotent, so adding it later changes only when
 * this fires.
 *
 * Gated on a resolved session: `flushOutbox` POSTs with a Firebase ID token, and
 * flushing before auth restores would 401 and burn the row's attempt budget
 * against nothing.
 *
 * Mounted once, in `(tabs)/_layout` — the tree behind the auth guard that every
 * signed-in surface lives under.
 */
export function useOutboxFlush(): void {
    const { user } = useAuth();

    useEffect(() => {
        if (user == null) return;

        // Fire-and-forget throughout: this is background reconciliation, and
        // per-row failures are already recorded on the queue rows themselves.
        void flushOutbox();

        const subscription = AppState.addEventListener('change', (state) => {
            if (state === 'active') void flushOutbox();
        });
        return () => subscription.remove();
    }, [user]);
}
