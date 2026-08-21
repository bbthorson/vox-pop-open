# @vox-pop/telephony

Vox Pop telephony service — tier-2 backend that owns Twilio integration.

## Scope

Per [`specs/data-separation.md`](../../specs/data-separation.md) § 5,
telephony is a **tier-2 service**: it owns one concern (Twilio / phone
integration) and persists canonical state by HTTP-calling the **Vox Pop
BFF** (`@vox-pop/api`), which is its only upstream. It is **proprietary**
(private monorepo only) — the open core lives in the standalone
[`bbthorson/antiphony`](https://github.com/bbthorson/antiphony) repo, not
here. (`apps/core-api` + `packages/core` were deleted in Stream 4 E2;
telephony's last `CORE_API_BASE_URL` call went with them in Stream 4 F7 C.)

Owned concerns:

- **Twilio Carrier Insights** — line-type lookup + carrier identification
  (`lib/lookup.ts`), and the carrier-specific forwarding instructions
  derived from it (`lib/carrier-codes.ts`). Those instructions are DERIVED,
  never stored: `POST` returns them once at setup, and
  `GET /users/me/call-forwarding/instructions` re-derives them from the
  saved carrier so a returning user can see the dial codes again.
- **Twilio number provisioning** — buy/release a dedicated number for the
  paid tier (`lib/twilio-numbers.ts`). Currently **gated off** by default:
  provisioning only runs when `TELEPHONY_DEDICATED_NUMBERS_ENABLED=true`,
  because each number is a real recurring Twilio charge.
- **SIP webhook routing** — inbound voice, DTMF, recording-complete, and
  the verification callback, authenticated by `X-Twilio-Signature`
  (`middleware/twilio-signature.ts`).
- **IVR call flow** — greeting, prompt menu, record (`lib/ivr-service.ts`),
  serialized to TwiML through a provider adapter (`lib/adapters/twilio.ts`).
  The captured voicemail becomes an Antiphony **reply post**: caller phone →
  uid, fetch the recording from Twilio, upload the bytes, write the reply —
  all four hops against the BFF's `system/*` routes, keyed by Twilio's
  `RecordingSid` as the idempotency key.
- **Outbound SMS** — the `/invite` link a first-time caller receives
  (`lib/sms.ts`), composed against `WEB_BASE_URL`.
- **IVR verification calls** — out-of-band test calls that confirm the
  user's forwarding actually lands here.
- **User-facing call-forwarding + lookup endpoints** — see the route table
  below. The dashboard's browser and apps/mobile call these cross-origin
  (CORS is scoped to `/users/me/*`); the apps/web proxy that used to front
  them is gone.

NOT owned:

- **Canonical call-forwarding data** — lives behind the BFF's
  **connector-config control plane** at
  `connector_configs/{ownerId}/items/telephony`, where telephony is the
  `telephony` connector. The document is a three-part envelope —
  `settings` (user-writable: phone, tier, voxpop number, …), `status`
  (connector-owned verification lifecycle, written only via the
  system-auth status-report endpoint so a user can't fake `verified`), and
  `enabled`. `lib/forwarding.ts` maps that envelope onto the flat
  `CallForwardingConfig` shape the routes and webhooks consume. See
  [`specs/archive/plan-b-connector-boundaries.md`](../../specs/archive/plan-b-connector-boundaries.md).
- **Canonical posts / replies / audio blobs** — the Antiphony platform,
  reached only through the BFF's system routes.
- **Token verification** — telephony cannot verify a Firebase token
  (no firebase-admin). `requireUserBearer()` is a *presence* check that
  stashes the bearer for forwarding; `requireVerifiedUser()` turns it into
  a real authentication check by asking the BFF `GET /api/v1/users/me` who
  the bearer belongs to. Any route that needs a trustworthy uid (or that
  never forwards the bearer, like phone-lookup) mounts the latter.
- **Firebase Admin** — banned at the ESLint level (`eslint.config.mjs`)
  so telephony can't accidentally couple to Firestore.

## Status

**Deployed and live on Cloudflare Worker `telephony.voxpop.audio`.** The service handles live
Twilio webhook ingress and call forwarding. Cloud Run was retired and deleted on 2026-08-19
following successful soak and custom domain verification. CI automatically deploys on push via
[`.github/workflows/deploy-telephony-worker.yml`](../../.github/workflows/deploy-telephony-worker.yml).

## Routes

| Method | Path | Auth | Notes |
|--------|------|------|-------|
| `GET` | `/` | none | Service identity |
| `GET` | `/health` | none | `{ ok, sha, deployedAt }` — `sha` is the deployed commit |
| `GET` | `/users/me/call-forwarding` | user bearer | Viewer's config; 404 when unset |
| `GET` | `/users/me/call-forwarding/instructions` | user bearer | Carrier dial-code steps re-derived from the saved config (pure table lookup, no Twilio call); 404 when unset. Separate route because instructions are derived, not part of the `CallForwardingConfig` record — see `specs/data-separation.md` § 6 |
| `POST` | `/users/me/call-forwarding` | user bearer (verified) | Line-type lookup → provision (paid tier) → persist; returns config + carrier instructions. 409 if already configured, 503 when dedicated numbers are gated off |
| `DELETE` | `/users/me/call-forwarding` | user bearer | Releases the dedicated number, deletes the config; `204` |
| `POST` | `/users/me/call-forwarding/verify` | user bearer (verified) | Places the verification call. No request body. Max 5 attempts |
| `GET` | `/users/me/phone-lookup?phone=` | user bearer (verified) | Twilio Lookup v2 line-type passthrough |
| `POST` | `/webhooks/sip` | Twilio signature | Incoming call: greeting + menu + record |
| `POST` | `/webhooks/sip/handle-input` | Twilio signature | Caller pressed a digit |
| `POST` | `/webhooks/sip/record` | Twilio signature | Recording complete → reply post + SMS invite |
| `POST` | `/webhooks/sip/verify-callback` | Twilio signature | Outbound verification call answered |

Responses use the standard envelope (`{ success, data }` / `{ success,
error, requestId }`), except the SIP webhooks, which return TwiML.

## Local dev

```bash
npm run dev -w @vox-pop/telephony
```

Defaults to port 8080, which the **Firestore emulator** also wants — run
telephony on another port when the emulators are up:

```bash
PORT=8081 npm run dev -w @vox-pop/telephony
```

Copy [`.env.example`](.env.example) to `.env` and fill it in; it documents
every var. The load-bearing ones: `VOXPOP_API_BASE_URL` (required, no
fallback — the BFF is `http://localhost:8091` locally), `SYSTEM_AUTH_TOKEN`
(must match the BFF's), `WEB_BASE_URL`, `TELEPHONY_PUBLIC_BASE_URL` (this
service's own public origin — the webhook URLs handed to Twilio and the
signature check are built from it), and the `TWILIO_*` credentials.

## Test / typecheck / lint / build

```bash
npm run typecheck -w @vox-pop/telephony
npm run test      -w @vox-pop/telephony
npm run lint      -w @vox-pop/telephony
npm run build     -w @vox-pop/telephony
```

## Deploy

**Cloudflare Worker `vox-pop-telephony`**, served at
`telephony.voxpop.audio` and deployed by
[`.github/workflows/deploy-telephony-worker.yml`](../../.github/workflows/deploy-telephony-worker.yml)
on pushes to `master` touching `apps/telephony/**` or `packages/**`.

The Cloud Run service, `deploy-telephony.yml` and `Dockerfile.telephony` were
**deleted 2026-08-19**, after Twilio's last number was repointed onto the custom
domain. There is no longer a rollback deployable: rolling back means deploying an
older commit.

Env vars and secrets (`TWILIO_*`, `SYSTEM_AUTH_TOKEN`,
`VOXPOP_API_BASE_URL`, `WEB_BASE_URL`, `TELEPHONY_PUBLIC_BASE_URL`,
`ALLOWED_ORIGINS`, …) are configured **on the service**, not in the
workflow — `gcloud run deploy` preserves any flag it isn't given, so a
deploy can't clobber them. The workflow stamps only `COMMIT_SHA` /
`BUILD_TIME` and then asserts `/health` echoes the commit it just built.

Twilio's console webhook URLs point at this service's Cloud Run origin.

### Cloudflare Workers (Phase B — LIVE; the Worker serves Twilio)

> **The Worker is the live path**, verified against the Twilio console 2026-08-17:
> `+1 262 810 3616` has
> `voice_url = https://telephony.voxpop.audio/webhooks/sip`, and a
> test call at 21:14:39 reached it. The heading here said "Twilio not repointed"
> until then — correct when written, stale at the repoint, and it misled a 4f
> planning pass into aiming a config flip at the Cloud Run service.
>
> Two things that follow, both easy to get wrong:
>
> - **Config changes must target this Worker.** Vars live in the committed
>   `wrangler.jsonc`, so a change is a commit plus `npm run deploy:cf`, and the
>   undo is the same again — there is no one-command env flip or rollback here, and
>   `gcloud run services update vox-pop-telephony` affects nothing a caller hears.
> - **CI deploys this as of 2026-08-17** —
>   [`deploy-telephony-worker.yml`](../../.github/workflows/deploy-telephony-worker.yml),
>   on every push to `master` touching `apps/telephony/**` or `packages/**`. It
>   stamps `COMMIT_SHA` and then *asserts* `/health` reports it, so "deployed"
>   cannot silently diverge from "running". Before that the live voice path had no
>   CI at all and `/health` said `sha: "dev"`.

This service also builds and runs as a Cloudflare Worker. Entry is
[`src/worker.ts`](src/worker.ts), config is [`wrangler.jsonc`](wrangler.jsonc);
`src/index.ts` remains the **local dev** entry (`npm run dev`) — it was the Cloud
Run standby until that path was retired 2026-08-19. This is
Phase B of [`specs/future/cloudflare-migration.md`](../../specs/future/cloudflare-migration.md)
— telephony goes first precisely because it holds no data, so it proves
Hono-on-workerd against real Twilio traffic before Phase C bets Neon on it.

```bash
npm run dev:cf    -w @vox-pop/telephony   # wrangler dev (reads .dev.vars)
npm run build:cf  -w @vox-pop/telephony   # bundle only, no deploy
npm run deploy:cf -w @vox-pop/telephony
```

**Nothing in the app code is workerd-specific** except the `browser` block in
[`src/lib/logger.ts`](src/lib/logger.ts), and that exists to *preserve* the Node
build's JSON output rather than to change behaviour. In particular the `twilio`
SDK needed no replacement — `validateRequest`, `twiml.VoiceResponse`, and the
REST client all work under `nodejs_compat` (verified against workerd; the bundle
is ~536 KiB gzipped, well inside the limit).

Two things to know before deploying:

- **`TELEPHONY_PUBLIC_BASE_URL` is webhook auth, not cosmetic config.** Twilio
  signs the URL it requested, and `middleware/twilio-signature.ts` rebuilds that
  URL from this var. It must equal the origin Twilio is actually calling, byte
  for byte — a mismatch 403s *every* webhook, which drops every inbound call. It
  therefore changes in the same step as the Twilio console, both when moving to
  `workers.dev` and again at any custom-domain cutover.
- **CI deploys this now; if you deploy by hand, use `deploy:cf` and never a bare
  `wrangler deploy`.** `/health` reads `COMMIT_SHA`/`BUILD_TIME` out of the
  environment, and nothing stamps them unless the deploy passes them as `--var`
  (which `deploy:cf` does, and which merges with `wrangler.jsonc`'s `vars` rather
  than replacing them — verified via `--dry-run`, so the seven configured vars are
  unaffected).

  **This warning was already here and the trap still happened.** Step 1 below
  recorded `/health` returning a real commit on 2026-08-15; by 2026-08-17 it
  reported `sha: "dev"`, so the Worker had been re-deployed bare at some point in
  between and the live voice path was running code nobody could identify. A
  documented convention lost to a bare command is exactly the thing CI removes,
  which is why
  [`deploy-telephony-worker.yml`](../../.github/workflows/deploy-telephony-worker.yml)
  exists and why it *asserts* the sha rather than trusting the deploy.

Cutover order, mirroring what `apps/web` did:

1. ✅ **Done 2026-08-15.** `deploy:cf`, four secrets set, validated on
   `https://vox-pop-telephony.bbthorson.workers.dev` (version `b38fbc6f`).
2. ✅ **Done.** Twilio's webhook repointed at the Worker; verified against the
   console 2026-08-17 (`voice_url` = the workers.dev `/webhooks/sip`), with
   `TELEPHONY_PUBLIC_BASE_URL` updated in the same step as signature auth requires.
   Cloud Run stays running as the standby.
3. Soak a full weekly traffic cycle before retiring the Cloud Run service —
   inbound call volume is bursty and weekday-shaped. Note the soak only means
   something now that CI stamps the deployed commit; before that, "the Worker has
   been up for a week" said nothing about *which* Worker.

**What step 1 established on *deployed* workerd**, as distinct from the
`wrangler dev` findings behind the table above:

- `/health` returns the deployed commit rather than `sha: "dev"`, so the Cloud
  Run workflow's "did we ship what we built" assertion has an equivalent here.
- **`TWILIO_AUTH_TOKEN` is populated at request time.** `requireTwilioSignature`
  returns **503** when it is unset and **403** when a signature is merely wrong;
  deployed probes returned 403, never 503. That is the empirical answer to this
  service's silent-degradation risk — secrets do reach module scope on a real
  Worker, not just under `wrangler dev`.
- The logger's `browser` block holds: `wrangler tail` shows `service`, `level`,
  and `time` present on a real log line — the three fields pino's default
  browser build drops.
- `signedUrl()` reconstructs exactly
  `https://telephony.voxpop.audio/webhooks/sip`, confirming
  `TELEPHONY_PUBLIC_BASE_URL` matches the origin byte-for-byte *before* a real
  call depends on it.

> **Step 2 is where a wrong `TWILIO_AUTH_TOKEN` value would first show.** The
> probes above prove the token is non-empty and that HMAC validation runs — they
> cannot prove the value matches the Twilio account, because signing a valid
> request requires the token itself. A wrong-but-non-empty token yields an
> identical `Invalid Twilio signature` 403. So repoint **one** webhook first and
> watch `npx wrangler tail vox-pop-telephony` for a
> `signature validation failed` on a call that should have passed, while every
> other number stays on Cloud Run.

## Architecture

```
     Twilio (SIP webhooks, signed)        apps/web dashboard (browser)
                  │                                    │
                  │  POST /webhooks/sip/*              │  /users/me/* (CORS)
                  ↓                                    ↓
              ┌───────────────────────────────────────────┐
              │              apps/telephony               │
              └───────────────────────────────────────────┘
                                  │  HTTP (user bearer | SYSTEM_AUTH_TOKEN)
                                  ↓
              ┌───────────────────────────────────────────┐
              │      apps/vox-pop-api (the BFF)           │
              │  connector config · voicemail routing ·   │
              │  caller identity · audio upload · replies │
              └───────────────────────────────────────────┘
                                  │  HTTP
                                  ↓
                    Antiphony platform (api.antiphony.dev)
                    canonical posts / replies / audio blobs
```

Telephony is "dumb" by design — it knows about phones and Twilio. It knows
nothing about the user data model beyond what it reads and writes through
the BFF's HTTP API.
