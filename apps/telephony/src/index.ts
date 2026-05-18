/**
 * Vox Pop telephony — Hono HTTP service.
 *
 * Tier-2 backend per specs/data-separation.md § 5. Owns Twilio
 * integration (Carrier Insights line-type lookup, dedicated-number
 * provisioning, SIP webhook routing, IVR verification calls). Persists
 * canonical state by HTTP-calling core-api.
 *
 * PR-E2 scaffold — no real endpoints yet. PR-E3 moves the IVR business
 * logic out of apps/web/src/services/ivr/. PR-E4 moves the SIP webhook
 * + user-facing setup/verify routes and retires the apps/web parity
 * routes (browser/mobile then hit telephony for actions, core-api for
 * reads).
 *
 * See specs/decoupling-migration.md § Post-4a Roadmap — PR-E.
 */

import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { app as createApp } from './app.js';

const app = createApp();

/** Bind to the port Cloud Run / App Hosting injects via `PORT`. */
const port = Number(process.env.PORT) || 8080;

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
