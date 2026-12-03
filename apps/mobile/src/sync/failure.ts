import { z } from 'zod';

/**
 * Failure classification — the rule that decides whether a flush attempt counts
 * against a row's retry budget.
 *
 * **This module is pure**, and it is the single most load-bearing decision in
 * the sync engine. `outbox.ts` retires a row after `MAX_ATTEMPTS` rejections so
 * one permanently-broken write can't wedge the head of the queue. That is
 * correct for a write the server keeps refusing, and catastrophic for a write
 * the server never saw: a user in a lift five times running would have their
 * edit quietly set aside, having done nothing wrong.
 *
 * So attempts count **rejections**, not **unreachability**:
 *
 *   - `permanent` — the server answered and refused (4xx), or answered
 *     something we cannot parse. Retrying the identical payload will get the
 *     identical answer, so it burns an attempt and eventually surfaces on the
 *     stuck-writes screen.
 *   - `transient` — we never got a usable answer: no response at all (airplane
 *     mode, DNS, TLS, timeout), a 5xx, or a throttle. The row keeps its full
 *     budget, the pass stops early, and `scheduler.ts` backs off.
 *
 * The one deliberate imprecision: `unwrapEnvelope` throws `ApiError(…, 500)`
 * for a malformed success envelope, which is indistinguishable here from a real
 * server 500. Both retry. Retrying a shape bug forever is wasteful; burning a
 * write's budget on a server hiccup is not recoverable — so the tie goes to
 * keeping the write.
 */

export type FailureKind = 'transient' | 'permanent';

/**
 * A queued write this build cannot turn into a request — unparseable JSON in
 * the `payload` column, a payload that no longer matches its schema, a row
 * missing the key its endpoint is addressed by.
 *
 * Its own type because the default classification is `transient` (anything with
 * no HTTP status never reached a server), and that default is exactly wrong
 * here: a `JSON.parse` failure will fail identically forever, so treating it as
 * a network condition would stop the pass at that row on every attempt and
 * wedge the whole queue behind it — the failure mode `MAX_ATTEMPTS` exists to
 * prevent, reintroduced one layer up.
 */
export class PayloadError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'PayloadError';
    }
}

/** The HTTP status an error carries, or null if it never reached a response. */
export function statusOf(err: unknown): number | null {
    if (typeof err !== 'object' || err === null || !('status' in err)) return null;
    const status = (err as { status: unknown }).status;
    return typeof status === 'number' ? status : null;
}

/**
 * Statuses below 500 that still mean "come back later".
 *
 * 429 is the one that actually fires: `POST /people/{uid}/notes` is rate-limited
 * at 20/min and a flush of a long offline session can walk straight into it.
 * Counting that against the rows would retire a backlog for being a backlog.
 */
const TRANSIENT_STATUSES = new Set([401, 408, 425, 429]);

export function classifyFailure(err: unknown): FailureKind {
    // A response we can't parse is a contract mismatch, not a network problem —
    // the identical request will produce the identical unparseable answer.
    if (err instanceof z.ZodError) return 'permanent';
    // Same argument on the request side: a payload we can't decode is not going
    // to decode next time either.
    if (err instanceof PayloadError) return 'permanent';

    const status = statusOf(err);
    if (status === null) return 'transient';
    if (status >= 500) return 'transient';
    if (TRANSIENT_STATUSES.has(status)) return 'transient';
    return 'permanent';
}

/** Human-readable one-liner for `last_error`, kept short enough to render. */
export function describeError(err: unknown): string {
    const status = statusOf(err);
    const message = err instanceof Error ? err.message : String(err);
    return status === null ? message : `${status}: ${message}`;
}
