---
status: active
last_validated: 2026-08-11
---

# Local Development Runbook

How to run Vox Pop locally against the Firebase emulators. The frontend clients (`apps/web`, `apps/public`, `apps/embed`) route their traffic through the Hono BFF composition gateway (`apps/vox-pop-api`), which mocks/proxies upstream calls and reads local Firebase data.

Running locally requires **three things up and wired together**: the emulators, the BFF API server, and the web client. `npm run dev:stack` does all of this in one command.

---

## TL;DR

```bash
npm run doctor       # check prerequisites (optional — dev:stack runs it first)
npm run dev:stack    # emulators + Hono BFF + web dashboard, all wired
```

Then open http://localhost:3000 and sign in locally:

```bash
curl -X POST http://localhost:3000/api/auth/dev-login   # session for seeded `devtester`
```

(`dev-login` is an `apps/web` route on :3000, not a BFF route — it mints the
`__session` cookie the browser then presents to the BFF on :8091.)

`Ctrl-C` tears the whole stack down.

---

## Prerequisites

| Requirement | Why | Check |
| :--- | :--- | :--- |
| **Node 22** (see `.nvmrc`) | Node 25 can crash on ESM/CJS interop loader issues | `node -v` |
| **JDK 21+ on `PATH`** | The Firebase emulators run on the JVM (firebase-tools rejects JDK < 21) | `java -version` |
| **Firebase CLI** | Emulator lifecycle (`firebase-tools` devDependency) | `npx firebase --version` |
| Free ports | 8080/9099/9199/4400 (emulators), 8091 (BFF), 3000 (web) | `npm run doctor` |

`npm run doctor` (`scripts/preflight.mjs`) checks all of these and prints the exact fix for anything missing.

---

## Ports

| Service | Port | Notes |
| :--- | :--- | :--- |
| Web (Next.js) | `3000` | `next dev` default |
| BFF (Hono) | `8091` | **Required** in `dev:stack` to avoid colliding with the Firestore emulator |
| Firestore emulator | `8080` | |
| Auth emulator | `9099` | |
| Storage emulator | `9199` | |
| Emulator UI | `4000` | inspect database records |

---

## Environment

`apps/web/.env.development` is **committed** (emulator-only credentials, no real secrets) and loaded automatically by `next dev`. It sets emulator mode and points the web app at the BFF on `:8091`. The BFF gets its environment (`PORT=8091`, `VOXPOP_USE_EMULATOR=true`) inline from the `dev:stack` startup script.

To run against a **real** Firebase project instead, create a gitignored `apps/web/.env.local` (it overrides `.env.development`) from `apps/web/.env.example`.

Everything aligns on project ID **`vox-pop-simple`** (the `.firebaserc` default and every admin-SDK fallback). The project ID must match across emulators, seed, BFF, and web or session-cookie verification fails.

### `SESSION_JWT_PRIVATE_KEY` (production only)

The BFF signs the session JWT apps/web verifies on every gated page render
(`apps/vox-pop-api/src/lib/auth/session-jwt.ts`). This secret holds the Ed25519
**private** JWK it signs with; the public half is served, unauthenticated, at
`/.well-known/jwks.json`.

**Locally you need nothing.** With the variable unset the BFF generates an
ephemeral keypair at boot and publishes it, so `npm run dev:stack` just works.
Sessions do not survive a BFF restart, which is the correct trade locally and
unacceptable in production — so the server **refuses to boot** in production
without it (`assertProductionKeyConfigured`). Without that guard, each Cloud Run
instance would sign with its own key and users would be logged out at random
depending on which instance served the request.

Generate and store one:

```bash
# Ed25519 private JWK, printed as a single line
node -e "import('jose').then(async j => {
  const { privateKey } = await j.generateKeyPair('EdDSA', { extractable: true });
  process.stdout.write(JSON.stringify(await j.exportJWK(privateKey)));
})"

# store it (printf, NOT echo — a trailing newline corrupts the JSON)
printf '%s' '<the JWK JSON>' | gcloud secrets versions add SESSION_JWT_PRIVATE_KEY \
  --project=vox-pop-simple --data-file=-
```

Then bind it on the BFF's Cloud Run service (see
`.github/workflows/deploy-bff.yml`), not on App Hosting: apps/web verifies with
the *public* key it fetches over HTTP and must never hold the private one.

**Rotating.** Set the secret to a JSON **array** of JWKs. Index 0 signs; every
entry is published, so tokens minted by the outgoing key stay valid for their
remaining 15 minutes. Drop the old entry on the next deploy:

```json
[ { "…new key…" }, { "…outgoing key…" } ]
```

`FIREBASE_SERVER_API_KEY` used to be documented here — a dedicated
Identity-Toolkit-scoped key for the server-side custom-token → ID-token
exchange. Identity phase 2 deleted that exchange along with the Firebase session
cookie, so the key and its Secret Manager entry are unused and should be
removed.

### `TWILIO_*` for phone OTP (production only)

Phone sign-in on the public prompt page and phone linking in Settings both go
through Twilio Verify (`apps/vox-pop-api/src/adapters/inbound/rest/auth-otp.ts`),
which needs **all three** of `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and
`TWILIO_VERIFY_SERVICE_SID` bound on the Cloud Run service. All three are in
Secret Manager; the first two are shared with `apps/telephony`.

**Locally you need nothing.** In dev the routes skip the SMS entirely and accept
the magic code `123456`. That fallback is gated on the *environment* being a dev
one (emulator, or `NODE_ENV !== 'production'`) — never on the config merely being
absent, which is how the deployed BFF spent weeks reporting SMS it had not sent
while accepting `123456` from anyone. A production instance with the vars
missing 503s on `/auth/otp/send` and rejects every code.

The Verify service is a Twilio-side resource, distinct from the phone number
telephony uses. To provision a new one (e.g. in a fresh account):

```bash
curl -u "$TWILIO_ACCOUNT_SID:$TWILIO_AUTH_TOKEN" -X POST \
  https://verify.twilio.com/v2/Services \
  --data-urlencode 'FriendlyName=Vox Pop' --data-urlencode 'CodeLength=6'
# store the returned VA… sid
printf 'VA…' | gcloud secrets create TWILIO_VERIFY_SERVICE_SID \
  --project=vox-pop-simple --data-file=- --replication-policy=automatic
```

Then grant `roles/secretmanager.secretAccessor` on it to
`firebase-app-hosting-compute@vox-pop-simple.iam.gserviceaccount.com` (pass
`--condition=None`) and bind all three with `gcloud run services update
vox-pop-api --update-secrets=…`.

### Optional BFF vars

- **`AUDIO_RENDITION_FUNCTION_URL`** — the deployed transcoder,
  [`apps/audio-rendition`](../apps/audio-rendition) on Cloud Run. (The name still says
  "function" because it predates the extraction from `functions/`, which was deleted
  2026-08-15; the env var kept its name so the repoint was a value change, not a
  rename.) Powers `GET /api/v1/replies/{id}/download`,
  which serves a named mp3 instead of the raw webm blob. **Unset is a supported
  state:** the route falls back to the stored blob URL (`format: 'original'`), so
  reply downloads still work locally without deploying a function — they just
  arrive as webm named after the content address. On Cloud Run this is set on the
  service alongside the other env vars (see `.github/workflows/deploy-bff.yml`).
  Telephony's own copy of the same URL is `TELEPHONY_AUDIO_FUNCTION_URL`. Both now
  point at the `vox-pop-audio-rendition` Cloud Run service; the old
  `audioRendition`/`telephonyAudio` function URLs are the rollback path only.

- **`DATABASE_URL`** — the Neon Postgres connection string
  (`apps/vox-pop-api/src/lib/neon.ts`). **Unset is still the normal state for
  local development**, and `npm run dev:stack` needs no change: with no value
  set, `lib/ports/bindings.ts` runs the whole stack on the Firebase emulators
  exactly as before.

  What changed on 2026-08-16 is that the variable is now **a switch, not just a
  connection string.** Wave 1 of
  [`specs/future/cloudflare-migration.md`](../specs/future/cloudflare-migration.md)
  § 6 landed seven adapters with both a Firebase and a Postgres implementation,
  and `bindings.ts` picks Postgres whenever this is set. So exporting it points
  FCM tokens, badge counters, SIP enrichment, prompt app-state, voicemail
  routing, connector configs and screening rules at your Neon branch — and
  nothing else, because the other adapters have no Postgres binding yet.

  Two consequences worth knowing before you export it:

  - **Migrate the branch first**, or those seven read an empty database rather
    than erroring:

    ```bash
    DATABASE_URL='postgresql://…' npm run migrate -w @vox-pop/api -- --dry-run
    DATABASE_URL='postgresql://…' npm run migrate -w @vox-pop/api
    ```

    For the **deployed** database use `migrate:prod` / `backfill:wave1:prod`
    instead, which read the connection string out of Secret Manager themselves.
    Never paste a production connection string onto a command line: npm echoes a
    failed command back verbatim, so a typo turns the password into terminal
    output. That is not hypothetical — it is why the Neon password was rotated on
    2026-08-16.

    Migrations are files in `apps/vox-pop-api/migrations/`, applied in order and
    recorded in a `schema_migrations` table. They are immutable once applied —
    editing one that has already run is a hard error, not a silent no-op.

  - **The test suite ignores it on purpose.** `vitest.setup.ts` deletes it, so an
    exported value cannot flip the suite onto your real branch mid-run. The
    Postgres adapter tests use an in-process PGlite database instead and never
    touch the network.

  When you do need one, **do not create a `.env` file for it.** The root
  `.gitignore` blocks `.env*` behind an explicit allow-list, so a template there
  is either invisible to git or one "helpful" ignore-rule fix away from being a
  committed credential. Export it in your shell instead, pointed at your own Neon
  **branch** database — never the shared one, since Phase C migrations are
  destructive by nature:

  ```bash
  export DATABASE_URL='postgresql://…-pooler.<region>.aws.neon.tech/voxpop?sslmode=require'
  ```

  Use the **pooled** endpoint (the `-pooler` host). `getSql()` works with either,
  but `getPool()` — the WebSocket handle for interactive transactions — exhausts
  the unpooled endpoint's much lower connection cap under ordinary concurrency.
  In production the value comes from Secret Manager (Cloud Run) or
  `wrangler secret put DATABASE_URL` (Workers), exactly as `SYSTEM_AUTH_TOKEN` does.

---

## Seed Data

`npm run seed:dev -w @vox-pop/web` (run automatically by `dev:stack`) is idempotent and writes:

- `devtester` (uid `dev-test-user-001`) — the inbox owner, **tier `free`**; `dev-login` signs in as this user by default.
- `devpro` (uid `dev-pro-user-001`) — the same, at **tier `creator_pro`**.
- `janereplies` (uid `seed-user-jane`) — a second person, so the People tab has a non-self replier.
- 3 prompts; 3 replies on the "embarrassing" prompt (2 from devtester, 1 from Jane).
- **Reply transcriptions live in the enrichment namespace** (`enrichments/replies/items/{id}`).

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
SYSTEM_AUTH_TOKEN=local-dev-system-secret-12345678 \
  node scripts/grant-tier.mjs --uid <uid> --tier creator_pro
```

Note the seeded AI enrichment on the fixture replies is written directly by the
seed script, so it is present regardless of tier. A reply scored *through the
pipeline* on a free account lands at `aiStatus: 'gated'` instead.

---

## Running Pieces Individually

If you need to run one service in isolation (emulators must be up first):

```bash
# 1. Start emulators only
npx firebase emulators:start --only auth,firestore,storage --project vox-pop-simple

# 2. Run BFF (must specify port 8091 to prevent collision)
PORT=8091 VOXPOP_USE_EMULATOR=true npm run dev -w @vox-pop/api

# 3. Run Web dashboard
npm run dev -w @vox-pop/web
```

**Running a piece individually skips the package build.** `dev:stack` and
`typecheck` build the workspace packages first (see below); the commands above
don't. If you've edited `packages/*` since your last build, run
`npm run build:packages` before them.

---

## Workspace packages (`packages/*`)

`@vox-pop/shared`, `@vox-pop/design-tokens`, `@vox-pop/ui`,
`@vox-pop/embed-ui`, and `@vox-pop/hosted` are consumed through their **built
`dist/`**, not their source. So editing one of them changes nothing downstream
until it's rebuilt:

```bash
npm run build:packages     # all five, in dependency order (~8s)
```

`npm run typecheck` and `npm run dev:stack` run this automatically
(`pretypecheck` / `predev:stack`), so the common paths are covered.

**The failure mode to recognize:** a type error naming an export you can plainly
see in the package source —

```
error TS2305: Module '"@vox-pop/design-tokens"' has no exported member 'FOO'
```

That is a stale `dist`, not a real error. Run `build:packages`. **One case the
hooks don't cover:** editing a package while `dev:stack` is *already running* —
the dev server keeps serving the old `dist` until you restart it. See
`docs/tech-debt.md` Architecture Drift #3 for the durable fix.

---

## Troubleshooting

- **`npm run doctor` fails on Node** — We pinned Node version to `"22.22.3"` in `package.json` to resolve Volta parser errors. Install it using your node manager of choice.
- **`java -version` not found, or "firebase-tools no longer supports Java version before 21"** —
  Install a JDK 21+ (`openjdk@21` or newer — `openjdk@25` works). On macOS the
  Homebrew JDK is often unlinked:
  `export PATH="/opt/homebrew/opt/openjdk@21/bin:$PATH"` (add to your shell profile), or `brew install openjdk@21`.
- **Port already in use** — `npm run doctor` names the PID holding each port. Run `kill -9 <PID>` to free it up.
- **Replies show "Transcription pending…" / reply search returns nothing** — The seed didn't write the enrichment documents. Re-run `npm run seed:dev -w @vox-pop/web` against a running emulator.
