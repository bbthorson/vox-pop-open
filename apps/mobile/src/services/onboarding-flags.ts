import { getDb } from '@/db';

/**
 * "Has this device run first-run onboarding for this account?" — the device
 * half of the gate rule in `onboarding-wire.ts`.
 *
 * **Keyed by uid, not global.** Signing out and into a different account on a
 * shared or handed-down phone must show that account its own first run;
 * a single global flag would silently swallow it.
 *
 * **Synchronous by design.** op-sqlite runs on JSI, so `app/index.tsx` reads
 * this during the render that decides where to send the user — no promise, no
 * extra loading state, and therefore no frame in which the inbox could paint
 * before the flow does. That is the whole reason this is a SQLite table rather
 * than AsyncStorage (see the v4 migration in `db/schema.ts`).
 */

const KEY_PREFIX = 'onboarding_seen:';

/**
 * Uids marked done during THIS process, consulted before the database.
 *
 * Insurance against exactly one failure mode, and it is the bad one: if the
 * write below throws (a full disk, a device left in a broken state), the flag
 * never lands, the gate keeps answering `onboarding`, and the user cannot reach
 * the app at all — a redirect loop caused by the storage layer rather than by
 * the routing. Holding the answer in memory means the current session proceeds
 * regardless, and the worst case degrades to "asked again next launch".
 */
const markedThisSession = new Set<string>();

function keyFor(uid: string): string {
    return `${KEY_PREFIX}${uid}`;
}

/** Has `uid` already been through the flow on this install? */
export function hasSeenOnboarding(uid: string): boolean {
    if (markedThisSession.has(uid)) return true;
    try {
        const { rows } = getDb().executeSync(`SELECT 1 FROM app_flags WHERE key = ? LIMIT 1`, [
            keyFor(uid),
        ]);
        return (rows?.length ?? 0) > 0;
    } catch (err) {
        // A read failure must not force the flow on someone who has already
        // done it — but it must not skip it for someone who hasn't, either.
        // "Not seen" is the recoverable direction: the cost is one extra pass
        // through a flow that is skippable for any usable account.
        console.warn('[onboarding] could not read the first-run flag', err);
        return false;
    }
}

/**
 * Record that `uid` has been through the flow on this install.
 *
 * Called on **every** exit — finish, skip, and the jump into call settings —
 * because the flag records "this device has shown its first run", not "the user
 * filled everything in". An account that is still missing a handle is held by
 * the server half of the gate instead, which is the half that should hold it.
 */
export function markOnboardingSeen(uid: string): void {
    markedThisSession.add(uid);
    try {
        getDb().executeSync(
            `INSERT INTO app_flags (key, value, updated_at) VALUES (?, '1', ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
            [keyFor(uid), Date.now()],
        );
    } catch (err) {
        // Swallowed on purpose: `markedThisSession` above already guarantees
        // the user gets out of the flow. Throwing here would turn a cosmetic
        // "you'll see this again next launch" into a failed completion.
        console.warn('[onboarding] could not persist the first-run flag', err);
    }
}
