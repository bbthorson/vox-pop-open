/**
 * Vox Pop BFF (`@vox-pop/api`) — Hono HTTP entry point.
 *
 * App-layer composition service and single origin for apps/web. Owns Vox Pop
 * app data + calls api.antiphony.dev over HTTP for canonical posts/audio.
 * See `apps/vox-pop-api/README.md` and `specs/archive/vox-pop-bff.md`.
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
        console.log(`[vox-pop-api] listening on http://localhost:${info.port}`);
    },
);

export { createApp };
export type AppType = Hono;
