import 'server-only';
import { cache } from 'react';
import { headers } from 'next/headers';
import logger, { correlationId } from '@/lib/logger';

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
 * Request-scoped route/pathname. Read once per render via `cache()` so
 * repeated `serverProxy` calls in the same render share one header read.
 *
 * The `x-pathname` header is injected by `middleware.ts` on every
 * `NextResponse.next()` branch. Non-page RSC contexts that bypass
 * middleware (or fail to set it) fall through to 'unknown' — the
 * aggregation query treats that as a no-op bucket.
 */
const getRoute = cache(async (): Promise<string> => {
    try {
        const h = await headers();
        return h.get('x-pathname') ?? 'unknown';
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
            logger.info('[serverProxy]', {
                method: name,
                durationMs,
                status,
                renderId,
                route,
            });
        }
    };
}
