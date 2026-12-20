import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { requestId } from './middleware/request-id.js';
import { errorHandler } from './middleware/error-handler.js';
import { callForwardingRoute } from './adapters/inbound/rest/call-forwarding.js';
import { phoneLookupRoute } from './adapters/inbound/rest/phone-lookup.js';
import { webhooksSipRoute, webhooksSmsRoute } from './adapters/inbound/rest/webhooks-sip.js';

/**
 * Hono app factory for the telephony service.
 *
 * Architecture: telephony is a tier-2 service per
 * specs/data-separation.md § 5. Owns Twilio integration (Carrier
 * Insights, dedicated-number provisioning, SIP webhook routing, IVR
 * verification call). Persists all canonical state via the Vox Pop
 * BFF's HTTP surface — does NOT touch the database directly. The ESLint config
 * (eslint.config.mjs) enforces this with import bans on firebase-admin
 * and @antiphony/core.
 *
 * Middleware order:
 *   1. request-id — first, so downstream middleware and the error
 *      handler can bind the correlation ID to log lines.
 *   2. CORS — scoped to `/users/me/*` so browser-direct dashboard +
 *      Expo-web mobile calls work. SIP webhook routes are explicitly
 *      OUT of scope — Twilio is a server-to-server caller with no
 *      browser context, so CORS would only add latency on the preflight.
 *   3. routes — each route file handles its own auth middleware.
 *   4. error-handler — `app.onError`, so it catches throws from any
 *      middleware or handler above.
 *
 * Exported as a factory (not a module-level `new Hono()`) so tests can
 * build fresh apps per test, and so `src/index.ts` stays dedicated to
 * the runtime `serve()` call.
 */

/**
 * Parse the `ALLOWED_ORIGINS` env var into the CORS allowlist. Identical
 * shape to `apps/vox-pop-api/src/app.ts::parseAllowedOrigins` — comma-separated
 * origins, whitespace trimmed, empty entries dropped. Falls back to a
 * localhost-only default when unset so first-run dev works without manual
 * config; production MUST set the env var explicitly.
 *
 * Exported for unit tests.
 */
export function parseAllowedOrigins(raw: string | undefined = process.env.ALLOWED_ORIGINS): string[] {
    if (!raw) return ['http://localhost:9002'];
    const entries = raw.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
    return entries.length > 0 ? entries : ['http://localhost:9002'];
}

export function app(): Hono {
    const a = new Hono();

    a.use('*', requestId());
    a.use('*', async (c, next) => {
        await next();
        c.header('X-Content-Type-Options', 'nosniff');
        c.header('Referrer-Policy', 'no-referrer');
        c.header('X-Frame-Options', 'DENY');
    });

    // CORS — scoped to user-facing routes only. Identity-shape matches
    // the BFF: allow Bearer + cookies + request-id pass-through. SIP
    // webhooks intentionally excluded — Twilio sends from servers, not
    // browsers.
    a.use(
        '/users/me/*',
        cors({
            origin: parseAllowedOrigins(),
            allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
            allowHeaders: [
                'Authorization',
                'Content-Type',
                'X-Request-ID',
            ],
            exposeHeaders: ['X-Request-ID'],
            credentials: true,
            maxAge: 7200,
        }),
    );

    // Service identity. No rate limit — health probes hit these.
    a.get('/', (c) =>
        c.json({
            service: 'vox-pop-telephony',
            version: '0.1.0',
            status: 'ok',
            requestId: c.get('requestId'),
        }),
    );
    // `sha`/`deployedAt` come from env vars stamped by the deploy workflow, and
    // the deploy asserts /health echoes the commit it just built — a green
    // deploy that shipped stale code is the failure mode that check exists for.
    // These MUST stay runtime `process.env` reads: esbuild's `define` is a
    // textual substitution done at BUILD time, which would freeze the fallback
    // into the bundle (the bug fixed for the BFF — see its esbuild.config.mjs).
    a.get('/health', (c) =>
        c.json({
            ok: true,
            sha: process.env.COMMIT_SHA ?? 'dev',
            deployedAt: process.env.BUILD_TIME ?? null,
        }),
    );

    a.route('/users/me/call-forwarding', callForwardingRoute);
    a.route('/users/me/phone-lookup', phoneLookupRoute);
    a.route('/webhooks/sip', webhooksSipRoute);
    a.route('/webhooks/sms', webhooksSmsRoute);

    a.onError(errorHandler);

    return a;
}
