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
import { assertProductionKeyConfigured } from './lib/auth/session-jwt.js';
import { isNeonConfigured } from './lib/neon.js';

/**
 * Refuse to boot in production without a session signing key.
 *
 * Checked here rather than lazily at first mint because the fallback's failure
 * mode is quiet: with an ephemeral per-instance key everything works until
 * Cloud Run starts a second instance, and then sessions break for whichever
 * share of traffic lands on the wrong one — an intermittent, load-dependent
 * logout that is miserable to diagnose. A failed deploy is far cheaper.
 */
assertProductionKeyConfigured();

/**
 * Refuse to boot without a datastore.
 *
 * This replaces `logSelectedStore()`, and the change from a log line to a hard
 * failure is the whole point. Throughout Phase C, an unset `DATABASE_URL` was a
 * legitimate state — it meant "still on Firebase" — so the only honest thing to
 * do was say which store had been selected and carry on. There is no Firebase
 * left to fall back to. An unset `DATABASE_URL` now means every read in the
 * service throws `NeonNotConfiguredError` at whatever route happens to run
 * first, which surfaces as a scatter of 500s rather than as a failed deploy.
 *
 * Checked here rather than lazily for the same reason as the session key above:
 * a startup probe that fails is cheap, and the alternative is a green deploy
 * that serves errors.
 *
 * Note this deliberately does NOT log which backend is in use. That question
 * had one answer worth publishing — "did the secret mount?" — and it is
 * answered by whether this line throws.
 */
if (!isNeonConfigured()) {
    throw new Error(
        'DATABASE_URL is not set (or is not a postgres:// / pglite:// URI). The BFF has no other ' +
            'datastore — see lib/neon.ts.',
    );
}

const app = createApp();

/** Local dev entry: bind to `PORT`. (Cloud Run and App Hosting, which used to
 *  inject it, are both retired — the deployed artifact is `worker.ts`.) */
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
