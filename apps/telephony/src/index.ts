/**
 * Vox Pop telephony — Hono HTTP service.
 *
 * Tier-2 backend per specs/data-separation.md § 5. Owns Twilio
 * integration (Carrier Insights line-type lookup, dedicated-number
 * provisioning, SIP webhook routing, IVR verification calls). Persists
 * canonical state by HTTP-calling the Vox Pop BFF (`@vox-pop/api`),
 * which is its only upstream.
 *
 * Live service: the SIP webhooks, the IVR call flow, and the
 * user-facing call-forwarding + phone-lookup routes all run here.
 * Twilio calls the webhooks directly and the dashboard's browser calls
 * the user-facing routes cross-origin — the apps/web proxy that used to
 * front both is gone. See apps/telephony/README.md for the route table.
 */

import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { app as createApp } from './app.js';

const app = createApp();

/** Local dev entry: bind to `PORT`. (Cloud Run and App Hosting, which used to
 *  inject it, are both retired — the deployed artifact is `worker.ts`.)
 *  Defaults to 8092, beside the BFF's 8091 — NOT 8081, which is Metro's, and
 *  where the mobile client used to point by mistake. */
const port = Number(process.env.PORT) || 8092;

serve(
    {
        fetch: app.fetch,
        port,
    },
    (info) => {
        console.log(`[telephony] listening on http://localhost:${info.port}`);
    },
);

// Re-export the app factory for tests.
export { createApp };
export type AppType = Hono;
