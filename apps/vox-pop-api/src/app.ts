import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { requestId } from './middleware/request-id.js';
import { errorHandler } from './middleware/error-handler.js';

/**
 * Hono app factory for the Vox Pop BFF (`@vox-pop/api`) — the app-layer
 * composition service and single origin for `apps/web`. Owns Vox Pop app data
 * (connectors, organizations, screening, notifications, channels,
 * app-enrichment) AND calls `api.antiphony.dev` over HTTP for canonical
 * posts/audio. Mirrors the apps/core-api / apps/relationships structure (plain
 * Hono, request-id → CORS → routes → onError).
 *
 * Routes mount under `/api/v1/*` (same prefix apps/web already targets on
 * core-api, so the Phase-B repoint is a base-URL swap, not a path rewrite).
 *
 * **A1 scaffold:** the route surface is intentionally EMPTY — only health
 * endpoints. App-layer route families (connectors → organizations → …) are
 * lifted out of core-api one PR at a time in A3; the Antiphony HTTP client
 * lands in A4. See specs/vox-pop-bff.md.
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

    // 2. CORS — scoped to the API surface (browser-direct calls from apps/web).
    //    Full method set: the app surface has CRUD (connectors PUT/PATCH,
    //    screening DELETE) beyond the GET/POST relationships needs.
    a.use(
        '/api/v1/*',
        cors({
            origin: parseAllowedOrigins(),
            allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
            allowHeaders: ['Authorization', 'Content-Type', 'X-Request-ID', 'Idempotency-Key'],
            exposeHeaders: ['X-Request-ID'],
            credentials: true,
            maxAge: 7200,
        }),
    );

    // 3. Health + service info. No auth (probes hit these).
    a.get('/', (c) =>
        c.json({
            service: 'vox-pop-api',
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

    // 4. Routes — mounted under /api/v1/* in A3. (Intentionally empty in A1.)

    // 5. Error handler — last, via onError so it catches throws from any
    //    middleware or handler above.
    a.onError(errorHandler);

    return a;
}
