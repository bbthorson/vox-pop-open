/**
 * Vox Pop telephony — Cloudflare Workers entry point.
 *
 * Phase B of `specs/future/cloudflare-migration.md`. The sibling
 * [`index.ts`](./index.ts) was the Node/Cloud Run entry and was kept as the
 * rollback path while this Worker soaked. **That soak is over**: the Cloud Run
 * service was deleted 2026-08-19 (as was apps/web's App Hosting backend, the
 * precedent this note used to cite), so `index.ts` is now the LOCAL DEV entry
 * and nothing else. This Worker is the only thing Twilio reaches.
 *
 * The two entries differ only in how the app gets its socket. Everything below
 * `app()` — routes, middleware, Twilio, the BFF client — is shared verbatim and
 * runtime-agnostic. There is no workerd-specific branch anywhere in this service
 * except the logger's `browser` block, which exists to preserve JSON output
 * rather than to change behaviour.
 *
 * ## Why there is no `env` plumbing here
 *
 * Workers hands bindings to the fetch handler as `env`, not as `process.env`,
 * which normally forces every `process.env.X` read in a ported service to be
 * rewritten. Not here: with `nodejs_compat` and a `compatibility_date` on or
 * after 2025-04-01, Workers auto-populates `process.env` from vars and secrets
 * — and it does so *before module evaluation*, so even the module-scope reads in
 * `lookup.ts`, `sms.ts`, and `twilio-numbers.ts` see real values.
 *
 * That last part was verified explicitly rather than assumed, because the
 * failure mode is silent: those three modules capture `TWILIO_ACCOUNT_SID` at
 * import time and degrade to a null client when it is missing. Empty env at
 * module scope would not throw — it would just stop sending SMS and return null
 * line types forever. See `apps/web/wrangler.jsonc`, which depends on the same
 * behaviour for `packages/bff-client`.
 *
 * ## Bindings
 *
 * None. This service holds no state; it reaches the BFF over HTTP and Twilio
 * over HTTPS. Config is vars + secrets only — see `wrangler.jsonc`.
 */

import { app as createApp } from './app.js';

const app = createApp();

export default app;
