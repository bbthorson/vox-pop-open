import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { requestId } from './middleware/request-id.js';
import { errorHandler } from './middleware/error-handler.js';
import { peopleRoute } from './adapters/inbound/rest/people.js';

/**
 * Hono app factory for the relationships service (tier-2, closed). Owns per-viewer
 * people enrichment — CRM notes/tags + identity-merge. Mirrors the
 * apps/telephony structure (plain Hono, request-id → CORS → routes →
 * onError). Routes are root-mounted (this service has its own origin); the
 * dashboard calls it directly via `NEXT_PUBLIC_RELATIONSHIPS_BASE_URL`.
 *
 * Exported as a factory so tests build a fresh app per test.
 */

/**
 * Parse `ALLOWED_ORIGINS` into the CORS allowlist. Identical shape to
 * `apps/core-api/src/app.ts::parseAllowedOrigins`. Falls back to localhost
 * when unset so first-run dev works; production sets it via apphosting.yaml.
 * Exported for unit tests.
 */
export function parseAllowedOrigins(raw: string | undefined = process.env.ALLOWED_ORIGINS): string[] {
    if (!raw) return ['http://localhost:9002'];
    const entries = raw.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
    return entries.length > 0 ? entries : ['http://localhost:9002'];
}

export function app(): Hono {
    const a = new Hono();

    // 1. Request ID — first, so downstream middleware + the error handler can
    //    bind it to log lines.
    a.use('*', requestId());

    // 2. CORS — scoped to the people surface (browser-direct dashboard calls).
    //    Same identity-shape as core-api: Bearer + credentials + request-id
    //    pass-through.
    a.use(
        '/people/*',
        cors({
            origin: parseAllowedOrigins(),
            allowMethods: ['GET', 'POST', 'OPTIONS'],
            allowHeaders: ['Authorization', 'Content-Type', 'X-Request-ID'],
            exposeHeaders: ['X-Request-ID'],
            credentials: true,
            maxAge: 7200,
        }),
    );

    // 3. Health + service info. No auth (probes hit these).
    a.get('/', (c) =>
        c.json({
            service: 'vox-pop-relationships',
            version: '0.1.0',
            status: 'ok',
            requestId: c.get('requestId'),
        }),
    );
    a.get('/health', (c) =>
        c.json({
            ok: true,
            sha: process.env.COMMIT_SHA ?? 'dev',
            deployedAt: process.env.BUILD_TIME ?? null,
        }),
    );

    // 4. Routes.
    a.route('/people', peopleRoute);

    // 5. Error handler — last, via onError so it catches throws from any
    //    middleware or handler above.
    a.onError(errorHandler);

    return a;
}
