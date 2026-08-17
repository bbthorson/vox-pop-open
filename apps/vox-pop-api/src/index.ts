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
import { logSelectedStore } from './lib/ports/bindings.js';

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
 * Say which store the migrated adapters selected.
 *
 * Not a guard — running on Firebase is a legitimate state throughout Phase C
 * (`specs/future/cloudflare-migration.md` § 6). But the two configurations are
 * indistinguishable from outside for as long as nothing goes wrong, and "did
 * the secret actually mount?" should be answerable from the logs rather than by
 * inspecting a revision.
 *
 * Deliberately says nothing about *which* adapters. `/health` returns the
 * deployed sha, and which adapters a commit switches is a property of that
 * commit — see `logSelectedStore` for why enumerating them here stopped.
 */
logSelectedStore();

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
