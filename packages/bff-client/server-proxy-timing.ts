import 'server-only';
import { cache } from 'react';
import logger, { correlationId } from './logger';
import { runtimeRegistry } from './runtime-registry';

/**
 * Request-scoped render ID. React's `cache()` memoizes per-request during
 * an RSC render, so every `serverProxy` call in the same page render
 * shares one ID. That's the seam downstream log aggregation needs to roll
 * up per-page p95 timings (e.g., group by `renderId`, sum durations,
 * compute p95 across the grouped sums).
 *
 * Using a separate ID from `withErrorHandler`'s `correlationId()` (which
 * is scoped to API requests) because RSC renders are a different
 * lifecycle — they aren't routed through `withErrorHandler`.
 */
const getRenderId = cache(() => correlationId());

/**
 * Resolves the current route label for the timing log. Null until an app
 * registers one; unregistered callers log `route: 'unknown'`.
 *
 * This used to be a direct `headers()` call from `next/headers`, which made
 * this module — shared by apps/web (Next) and apps/public (Astro on Cloudflare
 * Workers) — statically depend on Next. Two consequences, both bad:
 *
 *   - apps/public's Worker bundle pulled in Next's request-async-storage
 *     runtime (29 AsyncLocalStorage references) to serve a header read that can
 *     never work there.
 *   - The build only succeeded because apps/web's `next` happened to be
 *     installed in the same node_modules tree. Any build that installs a
 *     narrower dependency set — Cloudflare Pages' own Git builder does exactly
 *     that — died on `Rollup failed to resolve import "next/headers"`.
 *
 * Inverted so the Next-only API lives in the Next app. Same shape as the
 * `next/server` removal from rate-limit.ts.
 */
type RouteResolver = () => string | Promise<string>;

/**
 * Register how to label the current route in `[serverProxy]` timing logs.
 *
 * Call once at server startup. apps/web does this from its instrumentation
 * hook, reading the `x-pathname` header its middleware injects on every
 * `NextResponse.next()` branch. An app that does not register keeps its timing
 * logs; they just bucket under `route: 'unknown'`.
 */
export function setRouteResolver(resolver: RouteResolver): void {
    // Shared runtime registry, not module state — see runtime-registry.ts. This
    // resolver going missing only mislabels a log line, but it is registered from
    // the same `register()` as the bearer-token resolver, so a silent `unknown`
    // here is the visible tell that the auth one is also unregistered.
    runtimeRegistry().routeResolver = resolver;
}

/**
 * Request-scoped route/pathname. Resolved once per render via `cache()` so
 * repeated `serverProxy` calls in the same render share one read.
 *
 * Failures degrade to 'unknown' rather than propagating — a logging label must
 * never break the request it is describing. Non-page RSC contexts that bypass
 * middleware land here too; the aggregation query treats it as a no-op bucket.
 */
const getRoute = cache(async (): Promise<string> => {
    const routeResolver = runtimeRegistry().routeResolver;
    if (!routeResolver) return 'unknown';
    try {
        return await routeResolver();
    } catch {
        return 'unknown';
    }
});

/**
 * Wraps a `serverProxy` method with timing instrumentation. Logs method
 * name, duration in ms, success/error status, and the per-render ID on
 * every call.
 *
 * This is step 1 of Phase 3.1 (see specs/decoupling-migration.md §
 * Phase 3.1 Performance testing plan). The point is to capture an
 * in-process baseline in production for ≥24h BEFORE introducing the
 * HTTP alternative, so the post-flip p95 comparison has a real
 * reference to beat — not an estimate.
 *
 * Overhead: one `performance.now()` + one `cache()` read + one log line
 * per call. All O(1); negligible vs. the work being measured.
 */
export function withTiming<Args extends unknown[], Result>(
    name: string,
    fn: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result> {
    return async (...args: Args): Promise<Result> => {
        const start = performance.now();
        const renderId = getRenderId();
        const route = await getRoute();
        let status: 'ok' | 'error' = 'ok';
        try {
            return await fn(...args);
        } catch (err) {
            status = 'error';
            throw err;
        } finally {
            const durationMs = Math.round((performance.now() - start) * 100) / 100;
            logger.info({
                method: name,
                durationMs,
                status,
                renderId,
                route,
            }, '[serverProxy]');
        }
    };
}
