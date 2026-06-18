/**
 * Vox Pop relationships service — Hono HTTP entry point.
 *
 * Tier-2 deployable owning per-viewer people enrichment (CRM notes/tags +
 * identity-merge). See `apps/relationships/README.md` and
 * `specs/people-enrichment-split.md`.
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
        console.log(`[relationships] listening on http://localhost:${info.port}`);
    },
);

export { createApp };
export type AppType = Hono;
