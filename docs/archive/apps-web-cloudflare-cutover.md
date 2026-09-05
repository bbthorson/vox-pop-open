# apps/web → Cloudflare Workers cutover

Runbook for moving the inbox dashboard (`apps/web`, `inbox.voxpop.audio`) off
Firebase App Hosting and onto Cloudflare Workers via the OpenNext adapter.

**Status (2026-08-15): COMPLETE. Phases 0–6 EXECUTED — App Hosting is retired.**

`inbox.voxpop.audio` resolves to Cloudflare (`172.67.186.228`, `104.21.43.234`,
verified 2026-08-14) and is served by the `vox-pop-inbox` Worker. The cutover
landed 2026-08-09 — #861 ("Key rate limiting off CF-Connecting-IP after the
Cloudflare cutover") is post-cutover repair work, alongside #858 (jose WebCrypto
build), #856 (`keep_names`), and #854 (deleting the Firebase Hosting placeholder).

**The App Hosting backends were retired 2026-08-15.** Phase 6 is done. The
paragraphs below that describe `vox-pop` as a standing rollback path are kept as
the record of how the cutover was run; they no longer describe the live world.

**There is no rollback backend any more, and that changes the risk posture of
everything downstream.** Phase 5 worked only because the backend was never
stopped ("it resumes serving immediately"). That option is gone: the
`vox-pop-inbox` Worker is the only thing serving `inbox.voxpop.audio`, so a
Worker-breaking deploy is now an outage rather than a revert. Roll forward, or
roll back the Worker to a previous version — `wrangler rollback` and the version
list in the dashboard are the recovery path that replaced App Hosting.

Note what was *not* fully proven when the soak ended: the § Not yet proven list
still includes the OAuth callback/token-exchange/**refresh** paths. Refresh
failures surface when tokens age out, which is later than the soak covered — so
treat an unexplained re-login report as a candidate for this, not a mystery.

The repo-side cleanup landed with the retirement: `apphosting.yaml`,
`apphosting.web.yaml`, `apphosting.emulator.yaml`, both `apphosting` stanzas in
`firebase.json`, `apps/web/src/scripts/sync-secrets.js` (it shelled out to
`firebase apphosting:secrets:access`), and the App Hosting build step in
`ci.yml` are all deleted.

> **This header said "planned, not executed" until 2026-08-14**, five days after
> the cutover, while `apps/web/wrangler.jsonc` correctly recorded it as live.
> `CLAUDE.md` repeated the stale claim. Anyone reading the runbook would have
> concluded production was still on App Hosting and that stopping the Worker was
> safe. If you execute a phase, move this banner in the same change.

**Why this move:** `apps/web` is the last App Hosting backend. `apps/public` and
`apps/embed` are already Workers-with-static-assets deployed by Workers Builds.
Completing the move retires a whole deploy system, a second secret store, and
the always-warm `minInstances: 1` instance that App Hosting bills around the
clock for a single-creator inbox.

**The strategic frame:** this is a waypoint, not a destination. The BFF
(`apps/vox-pop-api`, Cloud Run) and Antiphony are both intended for Cloudflare
eventually, at which point the cross-cloud hop this cutover introduces closes
again. Its measured cost in the meantime is ~10–17ms on a normal dashboard
render (§ Feasibility evidence), which is why it is not worth an interim
Cloud Run migration to avoid.

---

## The shape of the change

**DNS is the switch. Everything before it is additive and invisible to
production.** You can build, deploy, and fully validate a Worker on a
`*.workers.dev` URL while `inbox.voxpop.audio` keeps serving from App Hosting,
untouched. The cutover is one record; the rollback is that record restored.

Do the phases in order. Phases 1–3 are safe at any time. Phase 4 is the only
one users can see.

---

## Phase 0 — Record the rollback anchor

Before touching anything, write these down. They are the undo button.

| Fact | Value (verified 2026-08-08) |
|---|---|
| Current DNS | `inbox.voxpop.audio. 300 IN A 35.219.200.205` (DNS-only, not proxied) |
| TTL | 300s — propagation each way is ≤5 min |
| Zone nameservers | `neil.ns.cloudflare.com`, `nataly.ns.cloudflare.com` (already Cloudflare) |
| App Hosting backend | `projects/vox-pop-simple/locations/us-east4/backends/vox-pop` |
| Backing Cloud Run svc | `projects/606365996287/locations/us-east4/services/vox-pop` |
| Rollout policy | auto-deploys from `master` |

The zone already being on Cloudflare is what makes this cheap: adding a Custom
Domain to the Worker rewrites the record and provisions the cert in one step,
with no registrar involvement.

---

## Phase 1 — Build configuration (no production effect)

Three in-repo changes. None of them alter what App Hosting builds or serves, so
they can land on `master` well ahead of the cutover.

### 1a. `apps/web/open-next.config.ts`

```ts
import { defineCloudflareConfig } from '@opennextjs/cloudflare';

export default defineCloudflareConfig();
```

Defaults only — no incremental-cache, tag-cache, or queue bindings. The inbox is
fully dynamic and session-scoped and uses no ISR, so there is nothing to cache
in R2/KV. Add bindings only if that changes.

### 1b. `apps/web/wrangler.jsonc`

```jsonc
{
  "name": "vox-pop-web",
  "main": ".open-next/worker.js",
  "compatibility_date": "2026-01-14",
  "compatibility_flags": ["nodejs_compat"],
  "assets": { "directory": ".open-next/assets", "binding": "ASSETS" }
}
```

`nodejs_compat` is **required**, not optional: the AT Proto OAuth dependency
tree imports `node:crypto`, `node:dns/promises`, and `node:net`. All three
resolve under the flag (verified), but without it the Worker fails at startup.

### 1c. Split the build script — the non-obvious one

`apps/web`'s current `build` ends with the App Hosting flattening dance:

```
… && cp -r .next/standalone/apps/web/. .next/standalone/ && rm -rf .next/standalone/apps && …
```

OpenNext runs the package's **own** `build` script and then reads
`.next/standalone/apps/web/.next/server/pages-manifest.json` — precisely the
path that dance deletes. The failure is a bare `ENOENT` that names the symptom,
not the cause. Leave `build` alone (App Hosting still needs it until Phase 6)
and add:

```jsonc
"build:packages:web": "npm run build -w @vox-pop/design-tokens && npm run build -w @vox-pop/shared && npm run build -w @vox-pop/ui && npm run build -w @vox-pop/embed-ui",
"build:cf": "npm --prefix ../.. run build:packages:web && next build && opennextjs-cloudflare build --skipNextBuild"
```

Two deliberate details, both mirroring [`apps/public/README.md`](../apps/public/README.md):

- **A scoped package build, not the root `build:packages`.** Workers Builds runs
  a *scoped* `npm clean-install` from the root directory, so `hosted` — which
  `apps/web` does not depend on — may not have its dependencies installed at
  all. Building it would fail the deploy.
- **`--skipNextBuild`.** `next build` is run explicitly by `build:cf` so the
  flattening dance never executes.

> **Always clean-build.** A stale `.next` from a prior App Hosting-shaped build
> produces the same `ENOENT` for a different reason and sends you chasing the
> wrong thing. `rm -rf .next .open-next` first.

### 1d. Add the adapter

```bash
npm install --save-dev --workspace @vox-pop/web @opennextjs/cloudflare
npm install --save-dev --workspace @vox-pop/web wrangler
```

`wrangler` is **not optional here, and it is not there for the CLI.** The adapter
declares it as a peer and imports it as a module — `unstable_startWorker`,
`unstable_readConfig`, `getPlatformProxy`. Because `.npmrc` sets
`legacy-peer-deps=true`, npm never installs that peer on the adapter's behalf, so
`apps/web` has to ask for it by name or nothing does.

That alone is still not enough, and this is the part that bites. `@astrojs/cloudflare`
(via `apps/public`) pins an **exact, older** wrangler, so npm gives it the root
`node_modules` slot and nests the `^4.118.0` copy under each app that asks for it.
Nesting is fine for `wrangler deploy` — that resolves a bin out of the app's own
`.bin` — but `@opennextjs/cloudflare` hoists to the *root* and resolves `wrangler`
from **its** location, not `apps/web`'s. The scoped clean-install then prunes
`apps/public` and takes astro's root copy with it, and the OpenNext CLI dies:

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'wrangler' imported from
  /opt/buildhome/repo/node_modules/@opennextjs/cloudflare/dist/cli/commands/populate-cache.js
```

A full local `npm ci` hoists astro's copy to the root and hides this completely,
so the failure only ever shows up on Workers Builds. The root `package.json`
carries an `overrides` entry forcing `@astrojs/cloudflare` onto the same range,
which collapses the tree to one hoisted wrangler that `apps/web` can actually see
— see the `//wrangler` note there. Reproduce the CI tree locally with a scoped
install rather than a root one:

```bash
cd apps/web && npm clean-install && ls -d ../../node_modules/wrangler
```

### 1e. Workers Builds settings — the ones that live OUTSIDE git

Workers Builds settings are dashboard state, not repository state. That is the
one real cost of this deployment model, so — exactly as
[`apps/public/README.md`](../apps/public/README.md) does for its Worker — they
are written down here, so that a future failure can be checked against them
rather than reconstructed from the dashboard.

| Setting | Value |
|---|---|
| Root directory | `apps/web` |
| Build command | `npm run build:cf` |
| Deploy command | `npx wrangler deploy` |
| Build watch paths | `apps/web/*`, `packages/design-tokens/*`, `packages/shared/*`, `packages/ui/*`, `packages/bff-client/*`, `packages/web-auth/*`, `packages/embed-ui/*` |
| Build variables | **none** — every `NEXT_PUBLIC_*` moved into the committed `.env.production` (#846) |

**The build command is the one to get wrong.** Left at the default `npm run
build`, Workers Builds would run `apps/web`'s *App Hosting* script — the one
ending in the `.next/standalone` flattening dance — which never creates
`.open-next/`; the deploy then fails on a missing `.open-next/worker.js`, naming
a file rather than the setting. (That is a trap to avoid, not the cause of the
2026-08 outage — see below.)

> #### Why it failed for six commits, and what a green local build proved (2026-08-09)
>
> `Workers Builds: vox-pop-inbox` failed on every commit from #842 until #851
> fixed it. The cause was in this repository after all: `@opennextjs/cloudflare`
> imports `wrangler` as a module, `apps/web` never declared it, and the root
> `node_modules/wrangler` slot belonged to `apps/public` (astro pins an exact,
> older wrangler). See #851 for the full mechanism and the lockfile dedupe.
>
> **The part worth remembering is why it was hard to see.** Workers Builds runs a
> clean-install SCOPED to `apps/web` — 1,642 packages against 2,587 for a full
> install — which prunes `apps/public` and takes that hoisted `wrangler` with it.
> A full local `npm ci` hoists the same copy and hides the bug completely:
>
> ```bash
> npm ci                                              # 2587 pkgs → build:cf PASSES (misleading)
> npm ci --workspace=apps/web --include-workspace-root # 1642 pkgs → build:cf FAILS as Cloudflare did
> ```
>
> So "I reproduced it locally and it built fine" is not evidence about this
> deploy, and neither is a green `build` job in CI. **Reproduce a Workers Builds
> failure with the scoped install**, which is what the `cloudflare-web-build` job
> in `.github/workflows/ci.yml` now uses for exactly this reason.

---

## Phase 2 — Environment and secrets

**The riskiest phase.** DNS is trivially reversible; a missed build-time
variable bakes `undefined` into the bundle and looks fine until someone hits the
feature that needs it.

App Hosting's `availability` field maps to **two different places** on
Cloudflare, and the distinction is load-bearing:

| App Hosting `availability` | Cloudflare home | Why |
|---|---|---|
| `BUILD` | Workers Builds → **Build variables** (dashboard) | `NEXT_PUBLIC_*` are inlined into the client bundle at build time; a runtime var is too late |
| `RUNTIME`, non-secret | `wrangler.jsonc` → `vars` | committed to git |
| `RUNTIME`, secret | `npx wrangler secret put <NAME>` | never committed |
| both | set in **both** places | |

With `nodejs_compat` and a `compatibility_date` ≥ 2025-04-01, Workers
auto-populates `process.env` from vars + secrets, so all the existing
`process.env.X` reads in `packages/bff-client` work unchanged. No adapter shim.

### Full inventory

Source: `apphosting.yaml` (base) + `apphosting.web.yaml` (web override) — **both
deleted 2026-08-15** with the App Hosting retirement. The table below is
therefore a historical record of what had to move, not a live file you can
diff against; `apps/web/wrangler.jsonc` is now the source of truth. Recover the
originals from git history if you ever need the exact prior values.

| Variable | Kind | App Hosting | → Cloudflare |
|---|---|---|---|
| `NEXT_PUBLIC_FIREBASE_API_KEY` | secret | BUILD, RUNTIME | Build var + `wrangler secret` |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | secret | BUILD, RUNTIME | Build var + `wrangler secret` |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | secret | BUILD, RUNTIME | Build var + `wrangler secret` |
| `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` | secret | BUILD, RUNTIME | Build var + `wrangler secret` |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | secret | BUILD, RUNTIME | Build var + `wrangler secret` |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | secret | BUILD, RUNTIME | Build var + `wrangler secret` |
| `NEXT_PUBLIC_FCM_VAPID_KEY` | secret | BUILD, RUNTIME | Build var + `wrangler secret` |
| `NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID` | secret | BUILD, RUNTIME | **Drop** — only `src/env.ts` reads it, and env.ts is imported by nothing |
| `NEXT_PUBLIC_FIREBASE_APP_CHECK_DEBUG_TOKEN` | secret | *(none listed)* | **Drop** — no App Check anywhere in the repo |
| `NEXT_PUBLIC_RECAPTCHA_SITE_KEY` | secret | BUILD, RUNTIME | **Drop** — see below |
| `SESSION_ENCRYPTION_KEY` | secret | RUNTIME | `wrangler secret` — **⚠️ see below** |
| `SYSTEM_AUTH_TOKEN` | secret | RUNTIME | `wrangler secret` |
| `NEXT_PUBLIC_BASE_URL` | `https://inbox.voxpop.audio` | BUILD | Build var — **⚠️ see Phase 3** |
| `NEXT_PUBLIC_PUBLIC_BASE_URL` | `https://voxpop.audio` | BUILD, RUNTIME | Build var + `vars` |
| `NEXT_PUBLIC_APP_DOMAIN` | `voxpop.audio` | BUILD, RUNTIME | Build var + `vars` |
| `NEXT_PUBLIC_VOXPOP_API_BASE_URL` | Cloud Run BFF URL | BUILD, RUNTIME | Build var + `vars` |
| `VOXPOP_API_BASE_URL` | Cloud Run BFF URL | RUNTIME | `vars` — required, no fallback |
| `NEXT_PUBLIC_TELEPHONY_BASE_URL` | Cloud Run telephony URL | BUILD, RUNTIME | Build var + `vars` |
| `NEXT_PUBLIC_MASTER_PROMPT_ID` | `master-prompt-id` | BUILD, RUNTIME | **Drop** — read by nothing, anywhere |
| `NEXT_PUBLIC_MASTER_USER_ID` | `master-user-id` | BUILD, RUNTIME | **Drop** — read by nothing, anywhere |
| `NEXT_PUBLIC_DEMO_HANDLE` | `voxpop.audio` | BUILD, RUNTIME | **Drop** — apps/public's, not apps/web's |
| `NEXT_PUBLIC_DEMO_PROMPT_ID` | `3mi5a5dynk2n3` | BUILD, RUNTIME | **Drop** — apps/public's, not apps/web's |
| `TRUSTED_PROXY_HOPS` | *(unset — defaults to 2)* | — | **`vars: "0"` — ⚠️ see below** |
| `APP_HOSTING_OPTIONS` | `{"env":"production"}` | BUILD, RUNTIME | **Drop** — App Hosting-only |
| `GCLOUD_PROJECT` | `vox-pop-simple` | RUNTIME | **Drop** — nothing reads it post-`firebase-admin` |
| `VOXPOP_BUILD_WORKSPACE` | `web` | BUILD | **Drop** — the build command selects the workspace |
| `ADMIN_SERVICE_ACCOUNT_JSON` | secret | BUILD, RUNTIME | **Drop after verifying** — see below |

### The build-variable list is SEVEN, and `apphosting.web.yaml` is not the source of truth

Exactly seven build variables have to be set on the Worker — the six Firebase
config fields consumed by
`packages/web-auth/lib/firebase/messaging-client.ts`, plus
`NEXT_PUBLIC_FCM_VAPID_KEY`, read by `apps/web/src/hooks/use-notifications.ts`.
FCM push is apps/web's one remaining browser-side Firebase consumer.

Seven further entries in `apphosting.web.yaml` are read by **no code at all**
and must not be carried across. The yaml accumulated them; a grep did not
confirm them. Verify against source before migrating any variable, not against
the yaml:

| Dead entry | Why |
|---|---|
| `NEXT_PUBLIC_RECAPTCHA_SITE_KEY` | Phone auth moved to Twilio OTP via the BFF and login is AT Proto. Every reCAPTCHA mention left in the tree is a comment explaining its own removal. |
| `NEXT_PUBLIC_FIREBASE_APP_CHECK_DEBUG_TOKEN` | No App Check anywhere in the repo. |
| `NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID` | Only `apps/web/src/env.ts` references it, and `env.ts` is imported by nothing. |
| `NEXT_PUBLIC_MASTER_PROMPT_ID` | No reference outside config files. |
| `NEXT_PUBLIC_MASTER_USER_ID` | No reference outside config files. |
| `NEXT_PUBLIC_DEMO_HANDLE` | Belongs to apps/public (`DemoEmbed.astro`, via its own `.env.production` + the `astro.config.mjs` allowlist). apps/web never reads it. |
| `NEXT_PUBLIC_DEMO_PROMPT_ID` | Same — apps/public's. |

Their Secret Manager entries and `apphosting.web.yaml` blocks can be deleted
independently of this cutover; nothing reads them on App Hosting either. Fold
that into Phase 6 alongside the already-flagged `FIREBASE_SERVER_API_KEY`.

### ⚠️ `TRUSTED_PROXY_HOPS` must change to `0`

This is the item most likely to be silently wrong after cutover, and it is
security-relevant.

[`packages/bff-client/rate-limit.ts`](../packages/bff-client/rate-limit.ts) derives the
client IP by taking the entry `TRUSTED_PROXY_HOPS` positions in from the right
of `X-Forwarded-For`. It defaults to **2**, tuned to App Hosting's exact ingress
chain (`<client>, <GCLB 35.219.x>, <GFE 192.178.13.x>`, confirmed 2026-07-21).

Cloudflare's ingress has no such chain — the Worker sees a single-entry XFF, and
`CF-Connecting-IP` is the canonical client-IP header. Leaving the default at 2
on Workers will read past the start of the list and yield `unknown`, which
buckets **every request together**. The file's own comments record what that
costs: it makes `auth` (5/min) and `burst` (20/min) *effectively global*.

Set `TRUSTED_PROXY_HOPS: "0"` in `vars`, then confirm against the
`[rate-limit] xff diagnostic` log line before trusting it.

Note also that `rate-limit.ts` says this value "must stay in step with
`apps/vox-pop-api/src/lib/client-ip.ts` — both sides share the same ingress."
**After this cutover that is no longer true.** apps/web is behind Cloudflare;
the BFF stays behind GCLB+GFE on Cloud Run. Update that comment in the same PR
or it will mislead the next person.

### ⚠️ `SESSION_ENCRYPTION_KEY` must carry over byte-identical

It is the AES-256-GCM key for AT Proto DPoP session blobs
([`session-crypto.ts`](../apps/web/src/lib/atproto/session-crypto.ts)). A
different value does not error — it silently fails to decrypt, and the session
store treats that as corruption and deletes the record. Every creator's linked
Bluesky account would need re-linking.

### `ADMIN_SERVICE_ACCOUNT_JSON` — verify, then drop

`firebase-admin` is unreachable from production: the three routes that import it
(`auth/dev-login`, `auth/e2e-login`, `seed`) short-circuit on a `NODE_ENV` guard
before their dynamic import, and `next.config.mjs` ignores the package entirely
on production server builds. This is the most privileged credential in the set —
do not copy it to a new platform on the assumption it might be needed. Confirm
the guards still hold, then leave it behind.

---

## Phase 3 — Validate on `*.workers.dev`

Deploy and exercise the app against the **real** BFF before any DNS change.

### ⚠️ The OAuth `client_id` trap

`buildAtprotoClientMetadata()` derives `client_id` from `NEXT_PUBLIC_BASE_URL`.
With the production value, the metadata served from a `workers.dev` origin will
claim `client_id: https://inbox.voxpop.audio/...` while being served from
somewhere else — the PDS rejects that mismatch and login fails.

To test the flow end-to-end pre-cutover, temporarily set `NEXT_PUBLIC_BASE_URL`
to the `workers.dev` URL so the metadata is self-consistent, then **flip it back
before Phase 4**. Sessions linked under the temporary `client_id` will not carry
over; that is expected and fine for a test.

### Checklist

- [ ] `/login` renders (fonts, Tailwind, branding)
- [ ] `/api/v1/atproto/client-metadata.json` returns correct `client_id` + both redirect URIs
- [ ] **Full AT Proto login round trip** — authorize → callback → session. This is the least-proven path (§ Feasibility evidence).
- [ ] Authenticated dashboard renders with real BFF data
- [ ] Create-prompt and create-reply write paths
- [ ] FCM push registration (the one live Firebase browser consumer)
- [ ] Rate-limit diagnostic log shows a real client IP, not `unknown` or a Cloudflare range
- [ ] Middleware redirects (`/dashboard/*` → `/*`, `/docs` → docs site)

### What the first `workers.dev` run actually hit (2026-08-09)

Three failures, none of which the feasibility spikes could have caught. All
are recorded because the visible symptom points away from the cause in each.

**1. `SYSTEM_AUTH_TOKEN` was never put on the Worker → every sign-in 502s.**
`wrangler secret list --name vox-pop-inbox` returned `SESSION_ENCRYPTION_KEY`
and nothing else. `SESSION_ENCRYPTION_KEY` gets all the warnings in this
document because a *wrong* value fails silently, so it is the one that got
copied; `SYSTEM_AUTH_TOKEN` is the one that was forgotten.

It is what authenticates the AT Proto **state store** — `systemAuthHeader()` in
`apps/web/src/lib/atproto/client.ts` throws outright when it is unset, inside
`client.authorize()`, which `authorize-login/route.ts` catches and reports as a
**502**. The browser only ever shows "Could not start Bluesky sign-in", and the
service worker turns the failed fetch into a synthetic **408**
(`sw-template.js:170`) alongside it — so the console shows two statuses and
neither one names a missing secret. Check the secret list first.

```bash
gcloud secrets versions access latest --secret=SYSTEM_AUTH_TOKEN \
  --project=vox-pop-simple | npx wrangler secret put SYSTEM_AUTH_TOKEN --name vox-pop-inbox
```

**2. `keep_names` defaults to `true` → `__name is not defined` on every
Worker-rendered page.** Wrangler's own esbuild pass over `.open-next/worker.js`
runs with esbuild `keepNames`, and `next-themes` serializes its anti-flash
script with `script.toString()` — so the injected `__name(…)` helper calls land
in an inline `<script>` that the browser cannot resolve. Fixed by
`"keep_names": false` in `wrangler.jsonc` (wrangler ≥ 4.13.0); see the comment
there. Only breaks theming, not sign-in, but it is a hard console error on
every dynamic page.

Worth noting *why* neither spike saw it: `next build`'s own prerender of
`/login` is webpack + SWC and contains no `__name` at all. The bug exists only
in the wrangler-bundled path, so a green local build — and a static-asset hit
on `/login` — are both silent on it.

**3. `jose` resolves to its Node build → `Unable to create JWT`, sign-in 502s
again.** After the `SYSTEM_AUTH_TOKEN` fix above, `POST
/api/v1/atproto/authorize-login` still returned 502 — with a *different*
message, `{"error":{"message":"Unable to create JWT"}}`, for every valid handle.

`jose@4` ships a Node build and a WebCrypto build, and its exports map has a
`workerd` condition selecting the right one. **That condition never fires.**
Webpack resolves `jose` during `next build` under the `require` condition, so
the Node build is baked into the server bundle before `opennextjs-cloudflare`
ever runs — OpenNext bundles an already-resolved graph.

workerd's `nodejs_compat` then half-supports what that build needs: it generates
an EC keypair fine and rejects the result at the signing call with
`TypeError: The "options.key" property must be of type string or an instance of
ArrayBuffer, … Received an instance of PrivateKeyObject`. `@atproto/jwk` catches
that and rethrows it as the much less helpful `JwtCreateError: Unable to create
JWT`, so the underlying cause never reaches the response.

Fixed by pinning `jose` to its WebCrypto build for the Cloudflare server bundle
only — a `jose$` alias in `apps/web/next.config.mjs`'s webpack hook, gated on
`NEXT_BUILD_TARGET=cloudflare`, which `build:cf` now sets. Guarded by
`apps/web/next.config.test.mts`.

Two things make this one nastier than it looks:

- **It is not just login.** Every DPoP proof is signed through this path, and so
  is the BFF-signed session JWT (`packages/bff-client/session-verifier.ts` uses the
  same library). Sign-in is simply where it fails first and loudest.
- **Nothing short of workerd reproduces it.** The Node build is correct — and
  faster — on real Node, so `npm test`, a local `next build`, and the App
  Hosting deploy are all green. Diagnosing it took a minimal Worker that aliased
  `jose` both ways and printed the error `cause` chain that the route discards.

A useful triage signal: a *bogus* handle returns `Failed to resolve identity`
instead, which means handle resolution — `node:dns`, `fetch` — is working and
the fault is specifically in crypto.

---

## Phase 4 — Cutover

1. Confirm `NEXT_PUBLIC_BASE_URL` is back to `https://inbox.voxpop.audio` and
   the Worker has been rebuilt with it.
2. **Delete the `inbox.voxpop.audio A 35.219.200.205` record** in the
   voxpop.audio zone (DNS → Records). This must happen first — see below.
3. Worker → Settings → Domains & Routes → **Add Custom Domain** →
   `inbox.voxpop.audio`.
4. Cloudflare provisions the record and the certificate. ≤5 min at TTL 300.
5. **Leave the App Hosting backend running.** It costs a little and it is the
   rollback path.

> #### This cannot be done from `wrangler` alone (attempted 2026-08-10)
>
> Declaring the Custom Domain in `wrangler.jsonc` and running `wrangler deploy`
> **fails**, and the runbook previously implied otherwise ("Cloudflare replaces
> the A record"). It does not replace anything while a record already exists:
>
> ```
> Hostname 'inbox.voxpop.audio' already has externally managed DNS records
> (A, CNAME, etc). Delete them first or try a different hostname. [code: 100117]
> ```
>
> Deleting the record needs `zone:dns:edit`. A standard `wrangler login` OAuth
> token carries **`zone (read)`** only — enough to deploy Workers, not enough to
> touch DNS — so step 2 is a dashboard action (or an API token minted for it),
> not something the deploy tooling can do.
>
> **The trap is what a failed attempt leaves behind.** Adding a `routes` block
> makes `workers_dev` default to `false`, and wrangler applies trigger changes
> *before* the Custom Domain call. When that call then fails, it prints
> "Successful trigger changes were not rolled back" and exits non-zero — but the
> workers.dev trigger is already gone. `vox-pop-inbox.bbthorson.workers.dev`
> starts returning `404` with Cloudflare `error code: 1042`, which looks like a
> broken Worker and not like a trigger that was silently removed by a deploy
> that failed. So a failed cutover attempt takes out the validation surface you
> would use to diagnose it.
>
> `"workers_dev": true` is now stated explicitly in `wrangler.jsonc` so this
> cannot recur. Keep it there until Phase 6.

> #### Rate limiting went global the moment the record flipped (2026-08-10)
>
> `TRUSTED_PROXY_HOPS: "0"` was set on the premise that "Cloudflare has no such
> chain — the Worker sees a single-entry XFF". **It sees no XFF at all.** From a
> live `wrangler tail` capture minutes after the cutover:
>
> ```
> cf-connecting-ip: 71.246.108.43
> x-forwarded-for : (absent)
> x-real-ip       : 71.246.108.43
> ```
>
> `extractClientIp` returns `'unknown'` with no XFF, and `'unknown'` is a real
> bucket rather than a bypass — so every request on the Worker shared one. The
> `auth` preset is 5/min, meaning five sign-in attempts by anyone locked out
> sign-in for everyone; `burst` (20/min) and `read` (60/min) were global the same
> way. No hop count can fix it: there is no chain to index into.
>
> Fixed with `CLIENT_IP_SOURCE: "cf"`, which switches `extractClientIp` to
> `CF-Connecting-IP`. It is opt-in per deployment rather than "use CF's header
> when XFF is missing", because that header is only trustworthy on a request
> that actually came through Cloudflare's edge — and the App Hosting origin is
> still directly reachable at `35.219.200.205` as the Phase 5 rollback, so an
> implicit fallback would hand anyone a rate-limit bypass via the origin.
>
> **How to verify it, without needing two machines.** Hit the host over IPv4 and
> IPv6: Cloudflare sees a different `CF-Connecting-IP` for each, so they must
> occupy different buckets.
>
> ```bash
> # exhaust IPv4 (auth = 5/min), then check IPv6 in the same window
> for i in $(seq 1 7); do curl -4 -s -o /dev/null -w '%{http_code}\n' -X POST \
>   https://inbox.voxpop.audio/api/v1/atproto/authorize-login \
>   -H 'content-type: application/json' -d '{"handle":"bsky.app"}'; done
> curl -6 -s -o /dev/null -w 'v6 %{http_code}\n' -X POST \
>   https://inbox.voxpop.audio/api/v1/atproto/authorize-login \
>   -H 'content-type: application/json' -d '{"handle":"bsky.app"}'
> ```
>
> Correct: `200 ×5, 429, 429` then `v6 200`. Broken: the v6 request also 429s.
> Run it in one window — a test that straddles the 60s boundary reads as a pass
> either way.

App Hosting will begin reporting its custom-domain checks as failing. Expected —
it no longer owns the record.

---

## Phase 5 — Rollback

If anything is wrong, in either order:

1. Remove the Custom Domain from the Worker.
2. Re-create `inbox.voxpop.audio A 35.219.200.205` as **DNS-only** (grey cloud,
   not proxied — it points at Google infrastructure).

≤5 min. Because the backend was never stopped, it resumes serving immediately.
No data migrates in this cutover, so there is nothing to reconcile.

---

## Phase 6 — Decommission (only after a soak)

Give it at least a full weekly traffic cycle. Then:

**Executed 2026-08-15.** Remaining unchecked items are follow-ups, not blockers —
the backend is already gone, so nothing below is load-bearing.

- [x] Delete the App Hosting backend `vox-pop`
- [x] Delete `apphosting.yaml`, `apphosting.web.yaml`, and `apphosting.emulator.yaml`
- [x] Remove both `apphosting` blocks from `firebase.json` (the backend list *and* the emulator stanza) — the file itself was deleted with the rest of GCP in #914
- [x] Delete `apps/web/src/scripts/sync-secrets.js` — it shelled out to `firebase apphosting:secrets:access`
- [x] Delete the App Hosting build step from [`ci.yml`](../.github/workflows/ci.yml)
- [x] Drop the dead `*.hosted.app` origins from `cors.json` and telephony's `ALLOWED_ORIGINS`
- [x] Update [`CLAUDE.md`](../CLAUDE.md)
- [ ] Remove the standalone copy-dance from `apps/web`'s `build` script; `build:cf` becomes `build`
- [ ] Retire the `VOXPOP_BUILD_WORKSPACE` indirection in the root `build` script — App Hosting was its only setter, so it now always resolves to its `'web'` default
- [ ] Remove `output: 'standalone'` from `next.config.mjs` if nothing else needs it
- [ ] Update [`specs/architecture.md`](../specs/architecture.md) and [`apps/README.md`](../apps/README.md) — both still describe apps/web as App Hosting-deployed
- [ ] **Ops:** delete orphaned Secret Manager entries (including `FIREBASE_SERVER_API_KEY`, long flagged unused)
- [ ] **Ops:** remove the stale `inbox.voxpop.phonicfactory.com` custom domain
- [x] ~~**Ops:** re-apply `cors.json` to the bucket~~ — moot. The Firebase
      Storage bucket holds nothing we need and blobs are on R2; `cors.json` was
      deleted 2026-09-05 rather than re-applied.

---

## What does *not* change

Worth stating plainly, because these are the things that sound risky and are
not:

- **The hostname.** `inbox.voxpop.audio` throughout — so the AT Proto
  `client_id` is unchanged (no PDS re-registration), session cookies keep
  working, and every share link and canonical URL still resolves.
- **The BFF.** Still Cloud Run, still `us-east4`, unmodified.
- **Linked Bluesky sessions**, provided `SESSION_ENCRYPTION_KEY` carries over.
- **Firestore, Storage, Cloud Functions, telephony.** Untouched.

---

## Feasibility evidence

Three spikes, 2026-08-08. All artifacts were throwaway; none of this is
committed except the `session-crypto` rewrite.

| Question | Result |
|---|---|
| Does the AT Proto cluster run on workerd? | **Yes, with one shim.** `node:crypto`, `node:dns/promises`, `node:net` all work under `nodejs_compat`; both handle resolvers (DNS *and* DoH) resolve; ES256 DPoP keypairs generate. |
| Blocker | `redirect: 'error'`, which workerd rejects **at `new Request()` construction** — so `NodeOAuthClient`'s injectable `fetch` option cannot fix it. Needs a global `Request`/`fetch` shim (map `error`→`manual`, restore rejecting semantics at fetch time via a `WeakSet`). With it, `authorize()` completes against `bsky.social` on stock defaults. |
| Does it build? | **Yes.** `output: 'standalone'` did not need removing; monorepo auto-detected. |
| Bundle size | **1.78 MB gzipped** (9.0 MB raw) against a 10 MB compressed limit — ~18% of budget. |
| Does it serve? | **Yes.** `/login` rendered correctly; `/api/v1/atproto/client-metadata.json` returned valid metadata. |
| Latency cost | **~10–17ms** per render. Measured from Cloudflare PoP EWR: Worker→BFF 20–25ms median vs. intra-region App Hosting (est. 5–15ms). The dashboard is fan-out, not a waterfall — `/` is **1** sequential BFF round trip, deep links are 3. For scale, the BFF's own Antiphony hop is 44ms. |

### Not yet proven

- The OAuth **callback / token-exchange / refresh** paths — only `authorize()`
  was exercised.
- An **authenticated dashboard render** against the real BFF (the build was
  validated against a placeholder API base).
- `next/image` optimization — Next's optimizer does not run on Workers; expect
  to need `unoptimized: true` or a custom loader. `remotePatterns` currently
  lists only `picsum.photos` and `firebasestorage.googleapis.com`.
- Behaviour on **deployed** Cloudflare rather than `wrangler dev`.
- The **global `Request` shim** is a monkey-patch. It only alters requests that
  explicitly asked for `redirect: 'error'`, but it wraps every `fetch` in the
  isolate. In `apps/web` it should live in `instrumentation.ts` so it installs
  before anything else runs.

### Latency caveat for a global audience

Workers run near the *viewer*. EWR is ~300km from `us-east4`, so the measured
20ms is close to a best case and valid for a US-East user. A European viewer's
Worker runs in Frankfurt, making every BFF call a ~90ms transatlantic hop — at
depth 3 that is ~300ms, not 50ms. App Hosting, pinned to `us-east4`, makes a
distant user pay the long haul *once* for the HTML and then serves BFF calls
intra-region. Smart Placement resolves this by relocating the Worker next to the
BFF, at the cost of the edge proximity. Irrelevant for a single-creator inbox;
watch it if the audience globalises before the BFF moves.

---

## Related

- [`apps/public/README.md`](../apps/public/README.md) — the Workers Builds
  pattern this follows, including the scoped-clean-install gotcha
- [`apps/embed/wrangler.jsonc`](../apps/embed/wrangler.jsonc) — assets-only
  Worker, and why Workers over Pages
- [`docs/local-dev.md`](./local-dev.md)
- [`specs/architecture.md`](../specs/architecture.md)
