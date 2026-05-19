import { Hono } from 'hono';
import { requestId } from './middleware/request-id.js';
import { errorHandler } from './middleware/error-handler.js';
import { callForwardingRoute } from './adapters/inbound/rest/call-forwarding.js';
import { phoneLookupRoute } from './adapters/inbound/rest/phone-lookup.js';
import { webhooksSipRoute } from './adapters/inbound/rest/webhooks-sip.js';

/**
 * Hono app factory for the telephony service.
 *
 * Current state (PR-E2): scaffold only. `/health` + service-identity at
 * `/`. No real endpoints — those land in PR-E3 (moved IVR business
 * logic) and PR-E4 (SIP webhooks + user-facing routes).
 *
 * Architecture: telephony is a tier-2 service per
 * specs/data-separation.md § 5. Owns Twilio integration (Carrier
 * Insights, dedicated-number provisioning, SIP webhook routing, IVR
 * verification call). Persists all canonical state via core-api's
 * HTTP surface — does NOT touch Firestore directly. The ESLint config
 * (eslint.config.mjs) enforces this with import bans on firebase-admin
 * and @vox-pop/core.
 *
 * Middleware order:
 *   1. request-id — first, so downstream middleware and the error
 *      handler can bind the correlation ID to log lines.
 *   2. routes — added per-route in their respective files (PR-E3+).
 *   3. error-handler — `app.onError`, so it catches throws from any
 *      middleware or handler above.
 *
 * Exported as a factory (not a module-level `new Hono()`) so tests can
 * build fresh apps per test, and so `src/index.ts` stays dedicated to
 * the runtime `serve()` call.
 */

export function app(): Hono {
    const a = new Hono();

    a.use('*', requestId());

    // Service identity. No rate limit — health probes hit these.
    a.get('/', (c) =>
        c.json({
            service: 'vox-pop-telephony',
            version: '0.1.0',
            status: 'ok',
            requestId: c.get('requestId'),
        }),
    );
    a.get('/health', (c) => c.json({ ok: true }));

    a.route('/users/me/call-forwarding', callForwardingRoute);
    a.route('/users/me/phone-lookup', phoneLookupRoute);
    a.route('/webhooks/sip', webhooksSipRoute);

    a.onError(errorHandler);

    return a;
}
