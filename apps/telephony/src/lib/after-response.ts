import type { Context } from 'hono';

/**
 * Hand-off for best-effort work that must outlive the TwiML response.
 *
 * On a Worker, a promise nobody awaits is not guaranteed to finish: once the
 * handler returns, the isolate may be torn down mid-flight, and a trailing
 * `.catch(() => {})` only makes that silent. `ExecutionContext.waitUntil` is
 * what keeps the invocation alive until the work settles.
 *
 * Returned as a plain callback so `ivr-service.ts` stays runtime-agnostic: the
 * route builds it from `c`, the service just calls `ctx.defer(promise)`.
 *
 * Off the Worker (the Node dev entry in `index.ts`, the test suite) Hono's
 * `c.executionCtx` getter throws rather than returning undefined, and Node keeps
 * the process alive for a pending promise anyway — so the work is left to run.
 */
export type Defer = (work: Promise<unknown>) => void;

export function deferFor(c: Context): Defer {
    let executionCtx: { waitUntil(promise: Promise<unknown>): void } | undefined;
    try {
        executionCtx = c.executionCtx;
    } catch {
        executionCtx = undefined;
    }
    return (work) => {
        // Never hand `waitUntil` a promise that can reject.
        const settled = work.catch(() => undefined);
        executionCtx?.waitUntil(settled);
    };
}
