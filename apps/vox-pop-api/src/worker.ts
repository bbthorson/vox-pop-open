/**
 * Vox Pop BFF (`@vox-pop/api`) — Cloudflare Workers entry point.
 *
 * Phase D of `specs/future/cloudflare-migration.md`, and the last service to
 * make the move. The sibling [`index.ts`](./index.ts) is the Node entry and
 * stays exactly as it was: it is the rollback path, and it must keep building
 * and deploying until this Worker has soaked — the same way `apps/telephony`
 * kept its Cloud Run service, and `apps/web` its App Hosting backend.
 *
 * The two entries differ only in how the app gets its socket. Everything below
 * `app()` — routes, middleware, ports, bindings — is shared verbatim and
 * runtime-agnostic. There is no workerd-specific branch anywhere in this
 * service except the logger's `browser` block, which exists to preserve JSON
 * output rather than to change behaviour.
 *
 * ## Why this was hard, and what made it easy
 *
 * `firebase-admin` is the one dependency that does not run on workerd, and for
 * most of this project's life it was reachable from every route. Removing it
 * was Phase C's whole exit condition, and with it gone this file is four lines.
 *
 * What remains all works here already, and none of it by luck:
 *
 *   - **Hono** is runtime-agnostic by design.
 *   - **`@neondatabase/serverless`** speaks HTTP and WebSocket rather than raw
 *     TCP, which is the one thing workerd cannot open. It was chosen for this
 *     in § 1, before any adapter was written.
 *   - **`jose`** is WebCrypto-based, so session verification and the FCM
 *     service-account assertion both work untouched.
 *   - **`aws4fetch`** signs R2 requests with WebCrypto and ships a `worker`
 *     export condition.
 *   - **`twilio`** was proven on workerd under `nodejs_compat` by
 *     `apps/telephony` against real traffic.
 *   - **`@google/genai`** resolves its `browser` export condition here, which
 *     is a `fetch`-based build with no Node dependencies.
 *
 * ## Why there is no `env` plumbing
 *
 * Workers hands bindings to the fetch handler as `env`, not as `process.env`,
 * which normally forces every `process.env.X` read in a ported service to be
 * rewritten. Not here: with `nodejs_compat` and a `compatibility_date` on or
 * after 2025-04-01, Workers auto-populates `process.env` from vars and secrets
 * — and it does so *before module evaluation*, which matters because this
 * service reads the environment at module scope in several places
 * (`lib/ports/bindings.ts` selects its blob stores at import).
 *
 * That is also why the boot assertions in `index.ts` are NOT repeated here.
 * They throw at module scope, and a Worker that throws at module scope fails
 * every request with no useful signal rather than failing a deploy. The
 * equivalent guard on this path is the `/health` sha assertion in
 * `.github/workflows/deploy-bff-worker.yml`, plus the fact that a missing
 * `DATABASE_URL` or R2 credential now throws loudly from
 * `selectStagedAudioStore` on the first request that needs one.
 *
 * ## Bindings
 *
 * None. Postgres is reached over HTTPS (Neon), R2 over its S3 API, Antiphony
 * and FCM over HTTPS. Config is vars + secrets only — see `wrangler.jsonc`, and
 * `lib/r2.ts` for why the S3 API was chosen over an R2 binding.
 */

import { app as createApp } from './app.js';

const app = createApp();

export default app;
