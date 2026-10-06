import type { Context } from 'hono';

/**
 * Keep best-effort follow-up work alive past the response.
 *
 * On a Worker, a promise nobody awaits is NOT guaranteed to finish: once the
 * handler returns its `Response`, the isolate may be torn down with that
 * promise still mid-flight. A floating `.catch()` makes the failure silent, not
 * the work durable — nothing logs, because the promise is never settled. Work
 * that should outlive the response has to be handed to
 * `ExecutionContext.waitUntil`, which extends the invocation until it settles.
 *
 * This is what kept new-reply pushes and the People rollup from landing: both
 * ran after `createReplyOrchestrated` returned, as several sequential I/O round
 * trips (profile read, token list, an OAuth token exchange, the FCM send), and
 * were routinely cut off.
 *
 * Off the Worker (the Node dev server, the test suite) there is no execution
 * context — Hono's `c.executionCtx` getter throws rather than returning
 * undefined — and Node keeps the process alive for a pending promise anyway, so
 * the work is simply left to run.
 */
export function runAfterResponse(c: Context, work: Promise<unknown>): void {
    let executionCtx: { waitUntil(promise: Promise<unknown>): void } | undefined;
    try {
        executionCtx = c.executionCtx;
    } catch {
        executionCtx = undefined;
    }
    // Callers attach their own `.catch` for logging; the extra one here only
    // guarantees `waitUntil` is never handed a promise that can reject.
    const settled = work.catch(() => undefined);
    executionCtx?.waitUntil(settled);
}
