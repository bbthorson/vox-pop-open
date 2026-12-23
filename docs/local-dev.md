---
status: active
last_validated: 2026-12-23
---

# Local Development Runbook

How to run Vox Pop locally. The frontend clients (`apps/web`, `apps/public`,
`apps/embed`) route their traffic through the Hono BFF composition gateway
(`apps/vox-pop-api`), which stubs the Antiphony upstream
(`apps/vox-pop-api/src/lib/antiphony-stub.ts`, selected by
`VOXPOP_ANTIPHONY_STUB=true`) and reads a local Postgres.

Running locally requires **at least two things up and wired together**: the BFF
API server and a client. `npm run dev:stack` brings up all of it, plus the
migrate and seed steps, in one command.

> **The Firebase emulators are gone**, along with the JDK they needed. The BFF's
> datastore is Postgres now, and `dev:stack` points `DATABASE_URL` at an
> in-process PGlite database — Postgres compiled to WASM, the same engine
> that backs every adapter test. Nothing to install, nothing to sign up for, and
> it works offline. See [PGlite](#pglite-the-default-local-database) below.

---

## TL;DR

```bash
npm run doctor       # check prerequisites (optional — dev:stack runs it first)
npm run dev:stack    # build packages, migrate + seed, then BFF + telephony + web + public, all wired
```

Then open http://localhost:3000 and sign in locally:

```bash
curl -X POST http://localhost:3000/api/auth/dev-login   # session for seeded `devtester`
```

(`dev-login` is an `apps/web` route on :3000, not a BFF route — it mints the
`__session` cookie the browser then presents to the BFF on :8091.)

`dev:stack` runs five processes under one `concurrently -k`: the package
watchers (`dev:packages`), the BFF on `:8091`, telephony on `:8092`, the web
dashboard on `:3000` and the Astro public site on `:3002`. `Ctrl-C` tears all
five down, including the Astro dev server. That is only true because `apps/public`'s `dev` script
pins `ASTRO_DEV_BACKGROUND=1`; see
[Astro auto-daemonizes under an AI agent](#astro-auto-daemonizes-under-an-ai-agent).

---

## Prerequisites

| Requirement | Why | Check |
| :--- | :--- | :--- |
| **Node 26** (see `.nvmrc`) | Node 25 crashes the BFF's dev server on an ESM/CJS interop error | `node -v` |
| Free ports | 8091 (BFF), 8092 (telephony), 3000 (web), 3002 (public) | `npm run doctor` |

That is the whole list. A JDK and the Firebase CLI used to be here and are not
any more — nothing in the local stack runs on the JVM.

`npm run doctor` (`scripts/preflight.mjs`) checks these and prints the exact fix for anything missing.

---

## Ports

| Service | Port | Notes |
| :--- | :--- | :--- |
| Web (Next.js) | `3000` | `next dev` default |
| Public (Astro) | `3002` | the capture surface + marketing site |
| BFF (Hono) | `8091` | Originally chosen to dodge the Firestore emulator on 8080. That emulator is gone; the port stays, because several committed dev configs name it. |
| Telephony (Hono) | `8092` | `apps/telephony`'s Node dev server (`src/index.ts`); production is `src/worker.ts`, which has no port. Not `8081`: that is Metro. `TWILIO_PHONE_NUMBER` is Twilio's test number, so shared-number setup completes, but the verification call needs real Twilio credentials and stays `pending`. |

The database has no port at all: PGlite runs **inside** the BFF process.
There is no server to start, no UI to open, and nothing to inspect it with but
SQL — see [Inspecting the local database](#inspecting-the-local-database).

---

## Environment

`apps/web/.env.development` is **committed** (dev-only values, no real secrets) and loaded automatically by `next dev`. It points the web app at the BFF on `:8091`. The BFF gets its environment (`PORT=8091`, `VOXPOP_LOCAL_DEV=true`, `DATABASE_URL`) inline from the `dev:stack` startup script.

`apps/public` needs **two** committed env files, because its dev server spans two
runtimes: `.env.development` feeds the Vite/Node side (the `NEXT_PUBLIC_*`
client inlining in `astro.config.mjs`), while `.dev.vars` feeds **workerd** —
since the Astro 7 / `@astrojs/cloudflare` 14 upgrade, dev SSR runs inside a real
Worker via `@cloudflare/vite-plugin`, and that Worker's `process.env` comes from
wrangler bindings (`wrangler.jsonc` `vars` overlaid by `.dev.vars`), not from the
Node process. Without `.dev.vars`, SSR routes like `/@handle` read the
**production** `VOXPOP_API_BASE_URL` from `wrangler.jsonc` and silently query
`api.voxpop.audio` instead of your local BFF.

### The root `vite` devDependency is load-bearing

The monorepo root `package.json` declares `vite` as a devDependency even though
nothing at the root imports it. That pin controls **which Vite npm hoists to
`node_modules/vite`**: root-level direct dependencies always win the hoist, so
`@cloudflare/vite-plugin` (hoisted to the root by `@astrojs/cloudflare`)
resolves the same Vite 8 that Astro 7 runs `astro dev` with. Before the pin, the
plugin deduped to a root-hoisted Vite 6 (then pulled in by `apps/embed`/vitest),
decided it was running under Vite < 7.2, and injected its **legacy** module
runner into workerd — which speaks a different invoke protocol than the Vite 8
dev server, crashing every `astro dev` startup with
``Missing field `moduleType` `` before the server became ready (`astro build`
was unaffected — the runner worker is dev-only). Keep the root pin in step with
the Vite major that `astro` ships. `apps/embed` is on Vite 8 too now, so the
lockfile holds a single copy.

`VOXPOP_LOCAL_DEV` means only "this is the local stack", and it is what gates the dev-only endpoints
(`/api/v1/system/dev/*`, `/api/v1/dev-avatars/*`) — deliberately a variable that
nothing which deploys ever sets. See `apps/vox-pop-api/src/lib/runtime-env.ts`
for why those gates do not key off `NODE_ENV` instead.

### Astro auto-daemonizes under an AI agent

`apps/public`'s dev script is `ASTRO_DEV_BACKGROUND=1 astro dev --port 3002`,
and the env var is the load-bearing part.

Astro 7 detects agentic coding environments — Claude Code, Cursor, Codex,
Gemini CLI and about a dozen others, via the `am-i-vibing` dependency, which
reads marker variables (`CLAUDECODE`, `CURSOR_TRACE_ID`, `AI_AGENT`, …) and
process ancestry. When it sees one, `astro dev` **forks the real server as a
detached background process** and the foreground process exits 0, printing:

```
Dev server running at http://localhost:3002 (pid 12527)
  Stop:   astro dev stop
  Status: astro dev status
  Logs:   astro dev logs
```

Handing an agent its terminal back is reasonable on its own. Under
`npm run dev:stack` it was fatal: `concurrently -k` kills every sibling as soon
as **any** process exits, and a clean exit 0 counts — so Astro *succeeding*
SIGTERM'd the BFF and web a few seconds after they came up, while the real
Astro server stayed alive, detached, holding `:3002` where the next
`npm run doctor` reported it as a mysteriously busy port.

The variable is the only off switch. Astro gates the behaviour on
`!process.env.ASTRO_DEV_BACKGROUND && isRunByAgent()`, and sets that same
variable on the detached child so it does not re-daemonize. There is no
`--no-background` flag, no `astro.config.mjs` option and no preference;
`--ignore-lock` is a hard error when the agent heuristic fires, not an opt-out.
Setting it ourselves makes us look like that child: one foreground server,
owned by `concurrently`, killed by `Ctrl-C` like everything else. `preview` has
the identical trap under `ASTRO_PREVIEW_BACKGROUND`, and is pinned the same way.

Nothing else changes: Astro still writes `.astro/dev.json`, so `astro dev stop`
and `astro dev status` keep working, and a lock left behind by a hard kill is
reaped on the next start by a pid + command check.

**This only reproduces under an agent.** In a plain human terminal `astro dev`
never daemonized, which is how the broken `dev:stack` survived on `master`.
If you are hunting a stack that dies seconds after "✓ Ready", check whether
your terminal is inside an agent session before you suspect your machine.


### `apps/public` pre-declares two Astro deps to the SSR dep optimizer

`apps/public/astro.config.mjs` lists `astro/app/manifest` and
`astro/assets/services/noop` in `vite.environments.ssr.optimizeDeps.include`.
That is not a performance tweak — without it `astro dev` **exits 1 during
startup**, every time, on a message that names neither Astro nor this app:

```
The file does not exist at ".../deps_ssr/server-BSi1sIAE.js?v=809299b4"
which is in the optimize deps directory. The dependency might be incompatible
with the dep optimizer. Try adding it to `optimizeDeps.exclude`.
```

Since the Astro 7 / `@astrojs/cloudflare` 14 upgrade, dev SSR runs inside
workerd, and `@cloudflare/vite-plugin` configures that Vite environment with
`optimizeDeps.noDiscovery: false` (keep discovering deps at runtime) and
`ignoreOutdatedRequests: true` (a worker cannot answer "reload the page").
Together those make a **late-discovered dependency fatal**: re-optimizing
rewrites the dep cache with fresh content-hashed chunk names and deletes the
old ones, while the module runner is still mid-import against the previous
pass. The two deps above are discovered late because Astro emits them as
imports inside *virtual* modules, which the scanner — it globs files on disk —
cannot see no matter what `optimizeDeps.entries` says.

Under `npm run dev:stack` that is not just a dead `:3002`: `concurrently -k`
kills every sibling when any process exits, so apps/public failing to start
took the BFF and apps/web down with it a few seconds after they came up. Same
blast radius as the daemonizing trap above, reached a different way — so if the
stack dies on startup, read the `[public]` lines before suspecting the BFF.

If an Astro upgrade moves those specifiers, Vite fails loudly and names the
list (`Failed to resolve dependency: <x>, present in 'optimizeDeps.include'`).
Re-derive it by clearing the cache and watching the optimizer:

```bash
rm -rf apps/public/node_modules/.vite
DEBUG=vite:deps npm run dev -w @vox-pop/public
```

Every `new dependencies found:` line printed *after* `dependencies optimized`
is a dep that needs to be in `include`.

The same block also subtracts `*.test.{ts,tsx}` from the optimizer's `entries`
for the `ssr` and `client` environments. Astro's own glob covers every
`.jsx`/`.tsx`/`.astro` file under `src/`, so the scanner followed the component
tests and pre-bundled `vitest` and `@testing-library/*` into both the browser
bundle and the workerd SSR bundle — nothing imports them at runtime.

**What this does *not* fix, because config cannot:** adding an import of a
package Vite has not pre-bundled yet *while the server is running* still
re-optimizes and reloads the worker mid-session. That is survivable now — the
server stays up — but the render in flight can fail once, typically as React's
`Invalid hook call … more than one copy of React in the same app`. It settles
on the next request; restart the dev server if it does not.


## PGlite: the default local database

`dev:stack` exports `DATABASE_URL=pglite://./.pglite/dev` unless you have
already set one. That selects an in-process Postgres
(`apps/vox-pop-api/src/lib/pglite-driver.ts`) with a file-backed data directory,
so your data survives a restart. Delete `.pglite/` to start clean; the next
`dev:stack` re-migrates and re-seeds.

To develop against a real Neon branch instead, export your own `DATABASE_URL`
before running — `dev:stack` will use it for both the seed and the BFF:

```bash
export DATABASE_URL='postgresql://…-pooler.<region>.aws.neon.tech/voxpop?sslmode=require'
npm run dev:stack
```

**PGlite is not Neon**, and the gap is worth knowing: no HTTP transport, no
pooling, no TLS, and — the one that has actually mattered — no real concurrency.
It is a single connection, so `SELECT … FOR UPDATE` never blocks and two
"concurrent" handle claims are merely sequential. Prove locking against a real
branch, not here.

## Inspecting the local database

There is no emulator UI. Query it with the same handle the app uses:

```bash
cd apps/vox-pop-api
DATABASE_URL='pglite://./.pglite/dev' npx tsx -e "…"   # see scripts/ for the pattern
```

In practice the seed's console output covers most of what the old UI was used
for, and `npm run seed:dev -w @vox-pop/api` is idempotent, so re-running it is
how you repair a database you poked at.

### `SESSION_JWT_PRIVATE_KEY` (production only)

The BFF signs the session JWT apps/web verifies on every gated page render
(`apps/vox-pop-api/src/lib/auth/session-jwt.ts`). This secret holds the Ed25519
**private** JWK it signs with; the public half is served, unauthenticated, at
`/.well-known/jwks.json`.

**Locally you need nothing.** With the variable unset the BFF generates an
ephemeral keypair at boot and publishes it, so `npm run dev:stack` just works.
Sessions do not survive a BFF restart, which is the correct trade locally and
unacceptable in production. Without a configured key, each Worker isolate would
sign with its own and users would be logged out at random depending on which
isolate served the request.

The guard differs by runtime. Under Node (`apps/vox-pop-api/src/index.ts`) the
server **refuses to boot** without it in production
(`assertProductionKeyConfigured`). The deployed BFF is a Worker
(`apps/vox-pop-api/src/worker.ts`), which has no startup step to fail. There,
a missing key shows up as a 500 on the first sign-in. Check it with
`wrangler secret list --name vox-pop-api` before trusting a fresh deploy.

Generate and store one:

```bash
# Ed25519 private JWK, printed as a single line
node -e "import('jose').then(async j => {
  const { privateKey } = await j.generateKeyPair('EdDSA', { extractable: true });
  process.stdout.write(JSON.stringify(await j.exportJWK(privateKey)));
})"

# keep the original in Secret Manager (printf, NOT echo — a trailing newline corrupts the JSON)
printf '%s' '<the JWK JSON>' | gcloud secrets versions add SESSION_JWT_PRIVATE_KEY \
  --project=vox-pop-simple --data-file=-

# then copy it onto the BFF Worker without printing it
gcloud secrets versions access latest --secret=SESSION_JWT_PRIVATE_KEY \
  --project=vox-pop-simple | npx wrangler secret put SESSION_JWT_PRIVATE_KEY --name vox-pop-api
```

Set it on the BFF Worker (`vox-pop-api`) only, never on apps/web: apps/web
verifies with the *public* key it fetches over HTTP and must never hold the
private one. The full list of BFF secrets is the comment block at the end of
`apps/vox-pop-api/wrangler.jsonc`.

**Rotating.** Set the secret to a JSON **array** of JWKs. Index 0 signs; every
entry is published, so tokens minted by the outgoing key stay valid for their
remaining 15 minutes. Drop the old entry once those have expired:

```json
[ { "…new key…" }, { "…outgoing key…" } ]
```

`FIREBASE_SERVER_API_KEY` used to be documented here — a dedicated
Identity-Toolkit-scoped key for the server-side custom-token → ID-token
exchange. Identity phase 2 deleted that exchange along with the Firebase session
cookie, so the key is unused; delete it from the Firebase project if it still exists.

### `TWILIO_*` for phone OTP (production only)

Phone sign-in on the public prompt page and phone linking in Settings both go
through Twilio Verify (`apps/vox-pop-api/src/adapters/inbound/rest/auth-otp.ts`),
which needs **all three** of `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and
`TWILIO_VERIFY_SERVICE_SID` set as Worker secrets (`wrangler secret put`); the
first two are shared with `apps/telephony`.

**Locally you need nothing.** In dev the routes skip the SMS entirely and accept
the magic code `123456`. That fallback is gated on the *environment* being a dev
one (`VOXPOP_LOCAL_DEV`, or `NODE_ENV !== 'production'`) — never on the config merely being
absent, which is how the deployed BFF spent weeks reporting SMS it had not sent
while accepting `123456` from anyone. A production instance with the vars
missing 503s on `/auth/otp/send` and rejects every code.

The Verify service is a Twilio-side resource, distinct from the phone number
telephony uses. To provision a new one (e.g. in a fresh account):

```bash
curl -u "$TWILIO_ACCOUNT_SID:$TWILIO_AUTH_TOKEN" -X POST \
  https://verify.twilio.com/v2/Services \
  --data-urlencode 'FriendlyName=Vox Pop' --data-urlencode 'CodeLength=6'
# keep the returned VA… sid in Secret Manager
printf 'VA…' | gcloud secrets create TWILIO_VERIFY_SERVICE_SID \
  --project=vox-pop-simple --data-file=- --replication-policy=automatic

# then copy it onto the BFF Worker
gcloud secrets versions access latest --secret=TWILIO_VERIFY_SERVICE_SID \
  --project=vox-pop-simple | npx wrangler secret put TWILIO_VERIFY_SERVICE_SID --name vox-pop-api
```

Set `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` on the Worker the same way if
they are not there already. A secret takes effect without a redeploy.

When a listener reports that the code never arrived, or sees "Something went
wrong" with a `Ref`, the table of Twilio errors and what each one means is in
`docs/listener-reply-flow.md` § "When the code does not arrive".

### Optional BFF vars

- **`ANTIPHONY_RENDITIONS`** — `"true"` to serve mp3 renditions from Antiphony's
  audio route (`?format=mp3`). Powers `GET /api/v1/replies/{id}/download`, which
  serves a named mp3 instead of the raw webm blob, and telephony's `<Play>`
  audio. Both deployables ship it as `"true"` in their `wrangler.jsonc`.

  **Unset is a supported state:** the download route falls back to the stored
  original (`format: 'original'`). It still goes through the BFF's
  `/api/v1/media/{token}` route, so it saves under the composed filename, with
  an extension that matches the bytes. The stub's audio URLs do not resolve, so
  no download returns real audio on the local stack.

  This used to be a chooser between two providers. `AUDIO_RENDITION_FUNCTION_URL`
  (and telephony's `TELEPHONY_AUDIO_FUNCTION_URL`) pointed at
  `apps/audio-rendition`, a Cloud Run transcoder in this repo, used whenever
  Antiphony could not serve a source. **That service moved to Antiphony and was
  deleted** (#914), and both vars went with it — nothing reads them now. So the
  flag is an on/off switch, and a legacy signed-GCS source has nothing to fall
  through to: it degrades to `original` rather than transcoding.

- **`DATABASE_URL`** — the connection string
  (`apps/vox-pop-api/src/lib/neon.ts`). **Required** — the BFF refuses to boot
  without it, because there is no longer any other datastore to fall back to.
  `npm run dev:stack` supplies a `pglite://` one, so you only set this yourself
  to point at a Neon branch.

  It accepts three schemes: `postgres://` and `postgresql://` (Neon), and
  `pglite://<dir>` (the local in-process driver). A scheme rather than a second
  variable, for the reason `lib/ports/bindings.ts` gives at length: a separate
  flag can disagree with the connection string, and every state where they
  disagree is a broken deployment.

  Two consequences worth knowing before you point it at Neon:

  - **Migrate the branch first**, or every adapter reads an empty database:

    ```bash
    DATABASE_URL='postgresql://…' npm run migrate -w @vox-pop/api -- --dry-run
    DATABASE_URL='postgresql://…' npm run migrate -w @vox-pop/api
    ```

    (`seed:dev` applies pending migrations itself, so `dev:stack` needs no
    separate step.) For the **deployed** database use `migrate:prod`, which
    reads the connection string out of Secret Manager itself. Never paste a
    production connection string onto a command line: npm echoes a failed
    command back verbatim, so a typo turns the password into terminal output.
    That is not hypothetical — it is why the Neon password was rotated on
    2026-08-16.

    Migrations are files in `apps/vox-pop-api/migrations/`, applied in order and
    recorded in a `schema_migrations` table. They are immutable once applied —
    editing one that has already run is a hard error, not a silent no-op.

  - **The test suite ignores it on purpose.** `vitest.setup.ts` deletes it, so
    an exported value cannot flip the suite onto your real branch mid-run. The
    Postgres adapter tests boot their own PGlite instance and never touch the
    network.

  Use Neon's **pooled** endpoint (the `-pooler` host). `getSql()` works with
  either, but `getPool()` — the WebSocket handle for interactive transactions —
  exhausts the unpooled endpoint's much lower connection cap under ordinary
  concurrency. **Do not create a `.env` file for it**: the root `.gitignore`
  blocks `.env*` behind an explicit allow-list, so a template there is either
  invisible to git or one "helpful" ignore-rule fix away from being a committed
  credential. Export it in your shell, against your own Neon **branch** — never
  the shared one. In production the Worker reads it from
  `wrangler secret put DATABASE_URL`, and the original lives in Secret Manager.
  The deploy workflow's migration step reads a third copy, the `production`
  environment secret on the repo. `docs/manual-bff-deploy.md` § Where the
  connection string lives has why there are several, and what rotating means.

- **`R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`** — the
  Cloudflare R2 credentials for the two blob stores, staged audio and profile
  avatars (`apps/vox-pop-api/src/lib/r2.ts`). **Unset is the normal state for
  local development**: `lib/ports/bindings.ts` falls back to in-process stores
  (`apps/vox-pop-api/src/adapters/outbound/memory/`), and the embed-redirect
  recording flow works end to end without an R2 token. Local avatars are served
  from `/api/v1/dev-avatars/*`.

  That fallback is dev-only *by construction* — each binding throws at import
  when R2 is unconfigured and `NODE_ENV=production`. Neither store has a durable
  fallback. A silent one would lose a visitor's recording whenever an isolate
  recycled between staging and binding, and report it to them as an expiry; for
  avatars it would break every later render of a URL already written to
  `users.avatar_url`. A deploy that refuses to boot is much cheaper.

  Set all three (an R2 API token scoped to *Object Read & Write*) only if you
  need to exercise the real bucket. As with `DATABASE_URL`, export them in your
  shell — there is deliberately no `.env` scaffold — and note that they select
  the **shared** `vox-pop-staged-audio` and `vox-pop-avatars` buckets unless you
  also set `R2_STAGED_AUDIO_BUCKET` and `R2_AVATARS_BUCKET`.

---

## Seed Data

Local data comes from two places, keyed to the same ids. **That alignment is
load-bearing: change one side, change the other.**

**`npm run seed:dev -w @vox-pop/api`** (`apps/vox-pop-api/scripts/seed-dev.ts`,
run automatically by `dev:stack`, and it applies pending migrations first) is
idempotent and writes what is ours to hold, in Postgres:

- `devtester` (uid `dev-test-user-001`) — the inbox owner, **tier `free`**; `dev-login` signs in as this user by default. It has a fake AT Protocol DID that `dev:stack` lists in `ADMIN_DIDS`, so it is also how you open `/admin` locally.
- `devpro` (uid `dev-pro-user-001`) — the same, at **tier `creator_pro`**.
- `janereplies` (uid `seed-user-jane`) — a second person, so the Relationships tab has a non-self replier.
- **Reply transcriptions in the reply enrichment record** (the `transcription` fallback field in the `reply_enrichments` table, with `aiStatus: 'complete'`), since there is no Antiphony transcript locally.
- The prompts' reply counts in `prompt_app_state`, and the People rollup Jane's reply implies.

**The Antiphony stub** (`apps/vox-pop-api/src/lib/antiphony-stub.ts`) serves the
prompts and replies from memory, because they are Antiphony's and not ours:

- 5 prompts: 3 by devtester (`seed-prompt-*`), 2 by Jane.
- 3 replies on devtester's "embarrassing" prompt (`seed-reply-1`…`3`: 2 from devtester, 1 from Jane).
- A prompt you create locally is transcribed on the spot: the stub honours the
  `processing.transcribe` that `POST /prompts` sends, and returns three timed
  stub segments across the prompt's duration, so the public page's captions and
  the share video have something to show. Replies are not transcribed at
  create (the seeded reply transcripts above stay the local source). Local audio
  does not play, so to see captions move, serve a stand-in for the
  `antiphony.invalid` audio URL (Playwright `context.route`).

This makes reply search verifiable locally: search `guitar` → 1 match, `pineapple` → 1 match.

### Testing a paid feature locally

Two users exist because a gate needs two accounts to test — free → upsell, and
`creator_pro` → feature. `devtester` is free on purpose: that is the majority
experience, and a pro-by-default fixture is how an upsell regression ships
unnoticed. Switch between them at `/dev-login`, or:

```bash
curl -X POST localhost:3000/api/auth/dev-login -d '{"as":"pro"}' \
  -H 'content-type: application/json'
```

To grant the tier to any other account (this is the **only** writer of
`UserRecord.tier` — see `docs/feature-gates.md`):

```bash
SYSTEM_AUTH_TOKEN_OPS=local-dev-system-secret-ops-12345678 \
  node scripts/grant-tier.mjs --uid <uid> --tier creator_pro
```

Note the seeded AI enrichment on the fixture replies is written directly by the
seed script, so it is present regardless of tier. A reply scored *through the
pipeline* on a free account lands at `aiStatus: 'gated'` instead.

---

## Running Pieces Individually

If you need to run one service in isolation:

```bash
# 1. Migrate + seed the local database (idempotent)
DATABASE_URL='pglite://./.pglite/dev' npm run seed:dev -w @vox-pop/api

# 2. Run the BFF
DATABASE_URL='pglite://./.pglite/dev' PORT=8091 VOXPOP_LOCAL_DEV=true \
  VOXPOP_ANTIPHONY_STUB=true \
  SYSTEM_AUTH_TOKEN_WEB=local-dev-system-secret-web-12345678 \
  SYSTEM_AUTH_TOKEN_PUBLIC=local-dev-system-secret-public-12345678 \
  SYSTEM_AUTH_TOKEN_TELEPHONY=local-dev-system-secret-telephony-12345678 \
  SYSTEM_AUTH_TOKEN_OPS=local-dev-system-secret-ops-12345678 \
  npm run dev -w @vox-pop/api

# 3. Run Web dashboard
npm run dev -w @vox-pop/web
```

Pass the **same** `DATABASE_URL` to both — PGlite's data directory is the
database, so two different paths are two different databases and the BFF will
come up against an unseeded one.

**Running a piece individually skips the package build.** `dev:stack` and
`typecheck` build the workspace packages first (see below); the commands above
don't. If you've edited `packages/*` since your last build, run
`npm run build:packages` before them.

---

## Workspace packages (`packages/*`)

`@vox-pop/shared`, `@vox-pop/design-tokens`, `@vox-pop/ui`,
`@vox-pop/brand-ui`, and `@vox-pop/hosted` are consumed through their **built
`dist/`**, not their source. So editing one of them changes nothing downstream
until it's rebuilt:

```bash
npm run build:packages     # all five, in dependency order (~8s)
```

`npm run typecheck` and `npm run dev:stack` run this automatically
(`pretypecheck` / `predev:stack`), so the common paths are covered. `dev:stack`
also runs `npm run dev:packages`, a `watch` script for each of the five, so
editing a package *while the stack is running* rebuilds its `dist/` and the web
and public dev servers pick it up.

**The failure mode to recognize:** a type error naming an export you can plainly
see in the package source —

```
error TS2305: Module '"@vox-pop/design-tokens"' has no exported member 'FOO'
```

That is a stale `dist`, not a real error. Run `build:packages`. **One case the
watchers don't cover:** the BFF and telephony run under `tsx watch`, which
ignores `node_modules`, so they do *not* restart when `@vox-pop/shared` or
`@vox-pop/hosted` rebuilds. The `dist/` is fresh, so restarting the stack is
enough. The history is in
`docs/archive/tech-debt-resolved-2026H1.md` § Architecture Drift #3.

---

## Troubleshooting

- **`npm run doctor` fails on Node** — it checks your Node *major* against
  `.nvmrc` (26.13.1). Volta users get the exact pin, `26.13.1`, from the `volta`
  field in the root `package.json`. Anyone else can install any Node 26.
- **BFF exits with "DATABASE_URL is not set"** — it refuses to boot without a
  datastore, deliberately: there is no fallback any more, so the alternative is
  a green start that 500s on the first read. Running it outside `dev:stack`?
  Export `DATABASE_URL='pglite://./.pglite/dev'`.
- **`ENOENT: mkdir` from PGlite** — the parent directory could not be created;
  check the path in your `DATABASE_URL` is writable.
- **Everything is empty after a clean checkout** — `.pglite/` is gitignored, so
  a fresh clone has no database. `npm run dev:stack` migrates and seeds it.
- **`dev:stack` comes up and immediately tears itself down** — the `[public]`
  process exits 0 right after "Dev server running at … (pid N)", and
  `concurrently` SIGTERMs the BFF and web. That is Astro daemonizing because it
  detected an AI agent; the fix is the `ASTRO_DEV_BACKGROUND=1` already pinned
  in `apps/public`'s dev script — see
  [Astro auto-daemonizes under an AI agent](#astro-auto-daemonizes-under-an-ai-agent).
  If you hit it anyway, you are running `astro dev` from somewhere that bypasses
  that script.
- **`[public]` dies on a fresh clone with "The file does not exist at
  `…/.vite/deps_ssr/…js?v=…`"** — Astro's SSR dependency optimizer discovering a
  new dep mid-boot, re-bundling, and triggering a reload that the workerd module
  runner answers with a now-stale `?v=` hash. It exits 1, so `concurrently -k`
  takes the rest of the stack with it. **It is a cold-cache race and it
  self-heals:** `node_modules/.vite/deps_ssr` is empty on a fresh
  `npm install`, each start caches more of the graph, and by the second or third
  `npm run dev:stack` it stops happening. Just run it again. If it persists past
  a few tries, `rm -rf apps/public/node_modules/.vite` and start over. If it
  *never* settles, a dep has started being discovered late every time: re-derive
  the `optimizeDeps.include` list as described in
  [`apps/public` pre-declares two Astro deps](#appspublic-pre-declares-two-astro-deps-to-the-ssr-dep-optimizer).
- **Port already in use** — `npm run doctor` names the PID holding each port. Run `kill -9 <PID>` to free it up.
  On `:3002` the culprit is often a detached Astro daemon from before the fix
  above, which no `Ctrl-C` ever reached — stop that one properly with
  `npm exec -w @vox-pop/public -- astro dev stop`.
- **429s from the BFF, or the dashboard bouncing to "couldn't load your
  profile"** — the rate limiter. It keys on client IP, and every local request
  comes from loopback, which `apps/vox-pop-api/src/lib/client-ip.ts` refuses to
  key on, so all local traffic shares one `unknown` bucket: 60 reads a minute
  for the whole stack. Normal clicking rarely reaches it; parallel tests or a
  script do. It resets within a minute. To switch the limiter off for a
  session, start the stack with `VOXPOP_DISABLE_RATE_LIMIT=true npm run dev:stack`
  (honoured only alongside `dev:stack`'s `VOXPOP_LOCAL_DEV`, never in
  production). The Playwright config sets it for e2e runs. Production is not
  affected: apps/web and the BFF share a zone, so Cloudflare passes each
  visitor's IP through on apps/web's server-side calls.
- **Replies show "Transcription pending…" / reply search returns nothing** — The seed didn't write the reply enrichments. Re-run `npm run seed:dev -w @vox-pop/api`.
