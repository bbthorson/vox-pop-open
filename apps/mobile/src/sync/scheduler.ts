import { AppState, type AppStateStatus } from 'react-native';
import { backoffDelayMs } from './backoff';
import { sync, type SyncResult } from './engine';
import { onEnqueue } from './outbox';

/**
 * When a sync pass runs.
 *
 * `engine.ts` decides what a pass does and guarantees only one runs at a time;
 * this module decides when to ask for one. Three triggers, plus a retry curve:
 *
 *   1. **App foreground** — `AppState` going `active`. The device may have been
 *      asleep for hours and the inbox is the first thing the user looks at.
 *   2. **A local write** — every `enqueue`, via the listener in `outbox.ts`.
 *      Inverted (the outbox publishes, this subscribes) so the dependency
 *      points one way; see `onEnqueue`.
 *   3. **Start-up** — one pass when the triggers are installed, which is the
 *      cold-launch case the foreground event does not cover (`AppState` is
 *      already `active`, so no change fires).
 *
 * ## The missing fourth trigger: connectivity regain
 *
 * There is no connectivity listener, because there is no connectivity API in
 * the dependency tree — neither `@react-native-community/netinfo` nor
 * `expo-network` is installed, and both are native modules, so adding one is a
 * prebuild, not an npm install. Adding a native module to learn something the
 * next failed request tells us anyway is a poor trade.
 *
 * So reconnection is handled by **retrying on a curve** instead of by an event:
 * a pass that comes back `stalled` schedules the next one, doubling from 5s to
 * a 5-minute ceiling (`backoff.ts`), and the first pass that is not stalled
 * resets the streak. The observable difference from a real listener is latency
 * — up to five minutes after a long outage instead of near-instant — and any
 * user-visible action (opening the app, making an edit) short-circuits it,
 * because both are triggers in their own right and both reset the streak.
 *
 * If the app ever takes a NetInfo dependency for another reason, subscribing
 * here is a four-line addition; the backoff stays as the safety net.
 */

/** Consecutive stalled passes. Drives {@link backoffDelayMs}. */
let stallStreak = 0;

/** The pending backoff retry, if any. At most one is ever outstanding. */
let retryTimer: ReturnType<typeof setTimeout> | null = null;

/** Installed-triggers guard, so a double mount doesn't double-subscribe. */
let installed = false;

function clearRetry(): void {
    if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
    }
}

/**
 * Ask for a sync pass. Fire-and-forget, coalesced by `engine.ts`, never throws.
 *
 * An explicit request cancels a pending backoff retry rather than racing it:
 * the user just gave us a reason to try now, and letting the old timer fire as
 * well would spend a second pass on the same queue.
 */
export function requestSync(): void {
    clearRetry();
    void sync().then(handleResult);
}

function handleResult(result: SyncResult): void {
    if (!installed) return;
    if (!result.stalled) {
        stallStreak = 0;
        return;
    }
    stallStreak += 1;
    scheduleRetry(backoffDelayMs(stallStreak));
}

function scheduleRetry(delayMs: number): void {
    if (!installed) return;
    // Never stack timers: a pass can be requested from three places, and each
    // stalling one would otherwise leave its own retry behind.
    clearRetry();
    retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!installed) return;
        void sync().then(handleResult);
    }, delayMs);
}

/**
 * Install the triggers and run one pass. Returns the teardown.
 *
 * Called from `useSyncTriggers` once a session exists — every endpoint the
 * engine touches is `requireAuth`-gated, so a pass before sign-in is a
 * guaranteed 401 that would burn attempts on rows the user did make.
 */
export function startSyncTriggers(): () => void {
    if (installed) return () => undefined;
    installed = true;

    const unsubscribeOutbox = onEnqueue(requestSync);
    const appStateSubscription = AppState.addEventListener('change', onAppStateChange);

    requestSync();

    return () => {
        installed = false;
        unsubscribeOutbox();
        appStateSubscription.remove();
        clearRetry();
        // Reset the curve on sign-out: the next session's first stall should
        // wait 5 seconds, not inherit the last one's ceiling.
        stallStreak = 0;
    };
}

function onAppStateChange(status: AppStateStatus): void {
    if (status !== 'active') return;
    // Coming back to the app resets the curve as well as triggering a pass:
    // whatever kept the last attempt from landing, the user has since moved,
    // unlocked, or changed networks, so the accumulated pessimism is stale.
    stallStreak = 0;
    requestSync();
}
