/**
 * Run-at-most-one, with a guaranteed follow-up — pure, and the reason `sync()`
 * is safe to call repeatedly and concurrently.
 *
 * A sync pass is asked for from three unrelated places (app foreground, the
 * backoff timer, every local write), so two requests overlapping is the normal
 * case rather than an edge one. Two overlapping *passes* would read the same
 * outbox and POST the same rows twice. But plain deduplication — "a pass is
 * running, have that one" — is wrong in the other direction, and wrong in the
 * way that loses writes:
 *
 *   > The running pass may already have read `pending()` before the caller's
 *   > row was inserted. Handing them that promise tells them their write has
 *   > been considered when it has not, and nothing will look again until the
 *   > next foreground.
 *
 * So the contract is: **at most one run at a time, and every caller is owed a
 * run that STARTS AFTER they called.** One queued follow-up satisfies every
 * caller in the window, since they all want the same thing — a fresh look.
 *
 * The driver is a loop rather than a promise chain, which is what makes "one at
 * a time" structural: there is exactly one `await run()` in flight per driver,
 * and exactly one driver. The flag is cleared BEFORE the run it triggers, so a
 * request arriving during that run sets it again and earns another.
 */
export function coalesce<T>(run: () => Promise<T>): () => Promise<T> {
    let inFlight: Promise<T> | null = null;
    let followUpRequested = false;

    async function drain(): Promise<T> {
        try {
            let result = await run();
            while (followUpRequested) {
                followUpRequested = false;
                result = await run();
            }
            return result;
        } finally {
            // Reached synchronously after the last `while` check — no
            // suspension point between "nobody asked" and "the door is open",
            // so a request cannot land in the gap and be dropped.
            followUpRequested = false;
            inFlight = null;
        }
    }

    return function request(): Promise<T> {
        if (inFlight) {
            followUpRequested = true;
            return inFlight;
        }
        inFlight = drain();
        return inFlight;
    };
}
