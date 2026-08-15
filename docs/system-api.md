# System API (`/api/v1/system/*`)

The **system API** is the BFF's internal callback surface: endpoints that
trusted sibling services (apps/web, apps/telephony, and future tier-2
deployables) call on behalf of an end user who has no user-auth context at the
call site. It sits **outside** the app-facing, OpenAPI-documented `/api/v1/*`
contract and carries **no stability guarantee** — both ends ship from this repo
and move together.

Handlers live in `apps/vox-pop-api/` — **the BFF**. This page was written when
that service was `apps/core-api`, which Stream 4 E2 deleted; the naming was
brought current on 2026-07-28, including `CORE_API_BASE_URL` →
`VOXPOP_API_BASE_URL`. Nothing about the surface itself moved.

> **Naming note.** The archived `specs/archive/decoupling-migration.md` planned
> this as `/api/internal/*`. That path was never built; the surface landed as
> `/api/v1/system/*` instead. The same spec's `POST /api/internal/enrichments/:replyId`
> enrichment write-back was also never built — hosted-tier enrichment runs in the
> Hono BFF (`apps/vox-pop-api`), pulling from Antiphony and writing app enrichments via
> `packages/hosted/services/reply-app-enrichment.ts` (`replyEnrichmentRef` helper in `functions/` remains for video callable support).

## Relationship to `/openapi.json`

These routes are **deliberately absent** from the emitted OpenAPI document, and
that exclusion is structural rather than a filter: they are plain Hono routers,
while every app-facing route is declared with `createAppRoute` on an
`OpenAPIHono` router. Only the latter contributes definitions, so a system route
cannot leak into the app-facing spec by accident. A contract test
(`apps/vox-pop-api/src/openapi-contract.test.ts`) asserts exactly that.

**So this page is the system surface's only documentation.** If you add a system
route, it will not show up anywhere else — write it up here.

> **One exception to the path convention.** `/api/v1/call-forwarding/*` is
> system-auth but does **not** live under `/system/`. Anything deciding what is
> internal must therefore key on the `requireSystemAuth()` middleware, not on
> the URL prefix.

---

## Authentication

Every system endpoint is gated by `requireSystemAuth()`
(`apps/vox-pop-api/src/middleware/system-auth.ts`) — **shared-secret bearer
auth**, distinct from the Firebase user-auth used by the public surface.

```
Authorization: Bearer <SYSTEM_AUTH_TOKEN>
```

- `SYSTEM_AUTH_TOKEN` is sourced from Secret Manager in prod (`apphosting.yaml`)
  and `.env` locally. Every caller in the trust circle shares the same secret.
- Comparison is constant-time (defends against timing side-channels).

| Condition | Status |
| --- | --- |
| Valid token | passes to handler |
| Missing / malformed `Authorization` header | `401` |
| Token mismatch | `401` |
| `SYSTEM_AUTH_TOKEN` env var unset | `503` (fail-closed) |
| `SYSTEM_AUTH_TOKEN` shorter than 32 chars | `503` (fail-closed) |

**End users must never reach these endpoints.** Several expose data or
privileges (mint a session cookie for any ID token, probe arbitrary
rate-limit keys, write identity records) that would be abusable with a user
token.

### Rotating `SYSTEM_AUTH_TOKEN`

Add a new Secret Manager version, then roll **every** consumer. Future hardening
(GCP-issued ID tokens) swaps in at this middleware and would retire this dance.

Learned the hard way during the 2026-07-20 rotation — all three of these caused
real breakage:

> **1. Never pipe `base64` straight into `--data-file=-`.** It emits a trailing
> newline, which gets stored *in the secret*. As of the 2026-07-20 hardening
> `requireSystemAuth` trims `SYSTEM_AUTH_TOKEN` once at the source, so its guards
> **and** the comparison all use the trimmed value — a newline-suffixed secret now
> authenticates correctly rather than silently matching nothing. Strip it at write
> time anyway, so what's stored is exactly the token:
>
> ```sh
> head -c 32 /dev/urandom | base64 | tr -d '\n' \
>   | gcloud secrets versions add SYSTEM_AUTH_TOKEN --project vox-pop-simple --data-file=-
> ```
>
> Verify before rolling anything: `… versions access latest … | xxd -p | tail -c 4`
> must not end in `0a`.

> **2. `:latest` resolves at container-instance startup, not at deploy.** So the
> moment a new version exists, cold-starting instances pick it up while warm ones
> don't — the cutover drifts instead of switching. Force it by updating each
> service (`gcloud run services update --update-secrets` / an App Hosting
> rollout) rather than letting instances cycle on their own.

> **3. The Cloud Scheduler job holds a literal copy**, not a secret reference. It
> must be updated explicitly or the enrichment sweep 401s every pass while
> everything else looks fine. And **pipe gcloud through
> `grep -viE "authorization|bearer"`** — it echoes the created/updated resource
> with headers included, which is how the old token leaked.

There is **no zero-downtime path**: the middleware compares against a single
value, so senders and validator cannot straddle two versions. Expect a window
where AT Proto login and rate-limit checks 401, and do it when traffic is low.

Consumers to roll, in one sitting:

| Consumer | Role | How it picks up a new version |
| --- | --- | --- |
| `vox-pop-api` (Cloud Run) | validates | `gcloud run services update --update-secrets` |
| `apps/web` (App Hosting `vox-pop`) | sends — incl. `atproto/callback` **login path** | App Hosting rollout |
| `reply-enrichment-sweep` (Scheduler) | sends | `jobs update http --update-headers` |
| `apps/telephony` | sends | *not deployed — no action today* |

Disable the superseded version only once every consumer is verified on the new
one.

## Response envelope

System endpoints use the same envelope as the rest of the BFF:

```jsonc
{ "success": true,  "data": <payload> }
{ "success": false, "error": { "message": string, "code"?: string }, "requestId": string }
```

`X-Request-ID` from the caller is propagated so log lines correlate across the
service boundary.

---

## Endpoints

All paths are relative to the BFF origin (`VOXPOP_API_BASE_URL`).

### Replies

#### `POST /api/v1/system/replies`
Create a reply on behalf of a resolved user. Used by channel services
(apps/telephony today) that capture a reply from a caller for whom they hold no
Firebase ID token — e.g. a Twilio SIP inbound call resolved to a uid via
`/api/v1/call-forwarding/by-phone`, followed by a recording upload. The channel
service trusts its own ingress and drives the canonical write through the BFF.

- **Rate limit:** `write`
- **Body:** `{ authorUid: string, promptId: string, audioUrl: string (url) }`
  — `authorUid` is the resolved uid the reply is attributed to, **not** the
  caller's identity.
- **Response:** the hydrated reply view — identical shape to user-auth
  `POST /api/v1/replies`.

### Voicemail routing (inbound channels)

#### `GET /api/v1/system/voicemail/routing?uid=<uid>`
Everything an inbound channel needs to answer a call, in one request (F7 C).
apps/telephony is the first caller; the planned Android voicemail app is the
second.

**This is the contract, not the IVR.** It answers the channel-agnostic question
— *"which of this user's prompts can a caller reach, and which do they get by
default?"* — and leaves every word the caller actually hears to the channel.
Nothing in the payload is Twilio-shaped.

- **Rate limit:** `read`
- **Query:** `uid` (1–128 chars) — the **recipient**, resolved out-of-band from
  the dialed number. The acting party is a service, not this user.
- **Response:** `{ default: Target | null, options: [{ extension, ...Target }] }`
  where `Target = { postId, title, audioUrl? }`. `title` falls back to the post's
  text, since the lexicon's `title` is optional and a caller has to hear
  *something* identifying the prompt.
- **Resolution, and why it degrades the way it does:**
  - `default` is the owner's configured `defaultPromptId`. If that is unset **or
    no longer resolves** (they deleted the prompt), it falls back to their newest
    live prompt — logging a warning in the deleted case. That fallback is what
    makes voicemail work for someone who has never opened a settings screen,
    which is everyone today, since the config UI does not exist yet.
  - `default: null` means the user has no prompts at all. The channel decides
    what to say about that.
  - An `options` entry whose post has since been deleted is **dropped silently**
    rather than failing the call: a stale extension should cost that one menu
    entry, never the whole voicemail.
- **Latency note:** one Antiphony read per addressable prompt, issued in
  parallel — the caller is on the phone.

Owner-facing counterpart: `GET|PUT /api/v1/users/me/voicemail*`, which IS in the
app-facing OpenAPI document.

### Audio upload (no-bearer callers)

#### `POST /api/v1/system/audio/upload`
The system-auth twin of `POST /api/v1/audio/upload` (F7 C) — same gate, same
broker-to-Antiphony hop, same blob-ref response. The only difference is where the
acting actor comes from: the caller asserts it as `authorUid`, having resolved it
out-of-band (telephony turns the inbound number into a uid via
`POST /api/v1/system/users/by-phone`), instead of it coming from a verified
session.

- **Rate limit:** `write`
- **Body:** `multipart/form-data` — `file` (MIME allowlist + 25MB ceiling from
  the shared `lib/audio-validation.ts` gate) and `authorUid` (1–128 chars, no
  slashes).
- **Response:** `{ blob: { $type: 'blob', ref: { $link: <cid> }, … } }` — the
  atproto blob ref a subsequent post embed carries.

**Why the bytes come to us rather than us fetching a URL.** The obvious shortcut
is to accept a provider recording URL and have the BFF fetch it. Deliberately
not done: it would put an authenticated fetch-any-URL primitive inside the BFF
(an SSRF-shaped capability guarded only by an allowlist we would have to keep
correct forever); it would move Twilio's credentials out of the one service with
any business holding them; and it does not generalize — the planned Android app
*has bytes* and no URL anyone else could fetch. A bytes-in contract serves both
callers; a URL-in contract serves only the one that happens to be Twilio.

### Call routing (reverse index)

Mounted at `/api/v1/call-forwarding` — **system-auth despite not living under
`/system/`** (see the path-convention note at the top). A Twilio SIP webhook
arriving at apps/telephony holds no user bearer; the dialed number is all it
has, so it resolves number → uid here before it can do anything else. These are
the first call in the inbound-call path.

Both read the connector-config primitive
(`connector_configs/{uid}/items/telephony`, Plan B B3'). The former per-user
CRUD (`/users/me/call-forwarding`) and the `by-uid` read/patch are retired —
telephony reads config and reports status through `/api/v1/connectors/*` and
`/api/v1/system/connectors/*` instead.

#### `GET /api/v1/call-forwarding/by-phone?phoneNumber=<e164>`
Find the uid behind a **free-tier forwarded** inbound number.
**Rate limit:** `read`. `404` when no forwarding config matches.

#### `GET /api/v1/call-forwarding/by-dedicated?voxpopNumber=<e164>`
Find the uid behind a **paid-tier dedicated Vox Pop** number.
**Rate limit:** `read`. `404` when no dedicated-number config matches.

- **Response (both):** `{ uid: string }`

### Identity for no-bearer callers

Mounted at `/api/v1/system/users` (F7 C). The pair that lets telephony turn a
phone call into a Vox Pop identity, plus the tier-grant path.

#### `GET /api/v1/system/users/:uid`
Profile by **uid**. **Rate limit:** `read`. `400` on a uid containing a slash,
`404` if no such user.

**Why this exists when `GET /api/v1/users/:handle` already does.** The public
route resolves a *handle*. Telephony resolves callers the other way round — SIP
ingress and the call-forwarding reverse-index above both hand it a *uid* — so it
had no way to hydrate one. Widening the public route to accept uids was
rejected deliberately: that would let anyone enumerate profiles by uid, a
capability a handle lookup does not grant. So the uid lookup lives here, behind
system-auth.

#### `POST /api/v1/system/users/by-phone`
Find-or-create the identity behind a phone number. **Rate limit:** `write` (it
mints).

- **Body:** `{ phoneNumber: string }` — **E.164 only**, e.g. `+15551234567`.
- **Response:** `{ uid: string }`

**This is the identity seam for voicemail.** The uid returned is the *same one*
the web OTP gate mints for that number, which is what makes a voicemail and an
on-domain reply from the same human resolve to one person rather than two.

**The number is validated strictly, never normalized.** A number we "fixed up"
could resolve to a *different person's* uid, and silently attributing someone's
voicemail to the wrong human is far worse than returning a 400. If a caller's
number does not arrive in E.164, that is a bug in the channel, and it should
surface as one.

> Related: a caller who **withholds** caller ID cannot be identified at all, and
> is attributed to the shared `ANONYMOUS_REPLIER_UID` sentinel (`guest_sip`) —
> which deliberately has no `users/` doc. See `docs/tech-debt.md` § Relationships
> tab, Cause 2 for how that surfaces in the People projection.

#### `PUT /api/v1/system/users/:uid/tier`
Set an account's paid tier — **the manual-grant path**. **Rate limit:** `write`.

- **Body:** `{ tier: 'free' | 'creator_pro', grantedBy: string }`
- **Response:** `{ uid: string, tier: string }`
- `400` on an unknown tier or a missing `grantedBy`; `404` if no such user.

**This is the only writer of `UserRecord.tier` in the tree.** Before it landed
nothing wrote the field, so every paid gate in `docs/features.yaml` was closed
for every account and call forwarding shipped gated, live, and unreachable.

**Why it's behind system-auth.** An endpoint a user can call to set their own
tier is not a gate. There is no self-serve purchase yet (no Stripe), so a grant
is an operator action, driven by [`scripts/grant-tier.mjs`](../scripts/grant-tier.mjs):

```bash
node scripts/grant-tier.mjs --uid <uid> --tier creator_pro
```

**Why a route rather than a Firestore script.** The route validates the tier
against `UserRecord`'s vocabulary (the likely wrong value, `'paid'`, is a real
tier on a *different* record), writes the whole provenance cluster —
`tierSource`, `tierGrantedAt`, `tierGrantedBy` — in one go, and logs an audit
line. A console edit does none of those. `apps/admin`, when it exists, calls
this endpoint for exactly that reason.

**Idempotent** (`PUT`) — re-granting a tier an account already has is a no-op.

**Downgrades use the same route.** `tier: 'free'` revokes. That is deliberate:
"gate the spend, not the teardown" applies to the grant path too, and a grant
that can't be reversed by the same mechanism is one mistake away from being
permanent.

### Connectors (ingestion plane)

Connector-reported status, deliberately excluded from the user-facing
`/api/v1/connectors/*` config write shapes (a user must not be able to fake a
`verified` state). See `specs/connector-ingestion-contract.md`.

#### `GET /api/v1/system/connectors/:connectorType/config?ownerId=<uid>`
Read an owner's connector config. **Rate limit:** `read`.

#### `POST /api/v1/system/connectors/:connectorType/status`
Report status for an owner. **Rate limit:** `write`.
- **Body:** `{ ownerId: string, status: Partial<ConnectorStatus>, enabled?: boolean }`
  — `enabled` lets a connector self-activate on successful verification
  (e.g. telephony's SIP verify callback); omitted leaves it unchanged.

### Rate limiting

#### `POST /api/v1/system/rate-limit/check`
Sibling-service rate-limit check. apps/web's rate-limit shim calls this instead
of touching Firestore directly, so apps/web carries no `firebase-admin`
dependency. Behavior matches the in-process `rateLimit(...)` Hono middleware
exactly (same collection, circuit breaker, fail-open/closed semantics).

- **Body:** `{ key: string, limit: number, windowMs: number }` — caller owns IP
  extraction and private-IP rejection; `key` is a `rate_limits/` doc id
  (no slashes / `.` / `..`).
- **Responses:**
  - `200 { success: true, data: { allowed: true } }`
  - `429 { success: false, error: { message, code: 'RATE_LIMITED' }, requestId }`
    — also returned on per-bucket contention.

### AT Protocol OAuth — state store

#### `GET|PUT|DELETE /api/v1/system/atproto-state/:key`
Backs apps/web's `@atproto/oauth-client-node` **stateStore** adapter, letting
apps/web drop `firebase-admin`. Firestore collection `atproto_oauth_states`,
one doc per in-flight OAuth flow.

- **`GET`** — fetch state; `404` if missing or expired. **TTL enforced on read**
  (~10 min): an expired doc is deleted as a side effect, then `404`.
- **`PUT`** — `{ state: <opaque JSON> }`, stamps `createdAt`. The state shape is
  owned by `@atproto/oauth-client-node` and treated as opaque server-side.
- **`DELETE`** — idempotent (`200` even if the key is missing).

### AT Protocol OAuth — session store

#### `GET|PUT|DELETE /api/v1/system/atproto-session/:key`
Backs apps/web's `@atproto/oauth-client-node` **sessionStore** adapter.
Firestore collection `atproto_oauth_sessions`, doc id = user's AT Proto DID.
**No TTL** — DPoP sessions are long-lived and refreshed on demand; a user
disconnecting their identity `DELETE`s the doc.

- **Encryption boundary:** the payload (DPoP keypairs + refresh tokens) is
  encrypted client-side by apps/web with `SESSION_ENCRYPTION_KEY` (AES-256-GCM)
  before `PUT`. **The BFF never sees plaintext and never holds the key.**
- **`PUT`** — `{ ciphertext: string }` (presence + string only; format opaque).

### Auth — session cookie minting

#### `POST /api/v1/system/auth/mint-session-cookie`
Exchange a Firebase ID token for a session cookie value. Called by apps/web's
`ensureSessionCookie` shim; moves the `firebase-admin`
`createSessionCookie(...)` call out of apps/web. The `/auth/session` route
itself stays on apps/web because the cookie must be set on apps/web's own
response (per-origin cookie semantics — see `specs/auth-architecture.md`).

- **Body:** `{ idToken: string, expiresInMs: number }` — `expiresInMs` bounded
  to Firebase's range (5 min – 14 days); apps/web uses 5 days.
- **Responses:**
  - `200 { success: true, data: { sessionCookie: string } }`
  - `400 { success: false, error: { message, code: 'INVALID_ID_TOKEN' }, requestId }`
    — Firebase rejected the token (expired, revoked, malformed, wrong project).

### Users — Bluesky identity

#### `PUT /api/v1/system/users/:uid/bluesky-identity`
Store `{ handle, did }` on a user. Called by apps/web's
`/api/v1/atproto/callback` after the OAuth flow completes server-side, where no
user-auth context exists (the request comes from the PDS, not the browser); the
uid is extracted from the OAuth state token.

- **Body:** `{ handle: string, did: string }` — `did` is `did:plc:…` / `did:web:…`;
  `handle` is the human-readable Bluesky handle. Both length-capped.
- **Responses:**
  - `200 { success: true, data: null }`
  - `404` — the user doc must already exist (caller maps to an
    `account_missing` redirect).

### AT Protocol — sign-in completion

#### `POST /api/v1/system/atproto/signin`
Complete the AT Protocol **login** flow. Called by apps/web's
`/api/v1/atproto/callback` when `state.mode === 'login'`. Finds an existing user
by DID, or creates a new Firebase Auth user + Firestore profile with an
auto-derived handle, then mints a custom token for `signInWithCustomToken`.

- **Body:** `{ did: string, handle: string }`
- **Response:** `{ customToken: string, uid: string, isNewUser: boolean }`

---

### Reply enrichment — reconciliation sweep

#### `POST /api/v1/system/enrichment/sweep`
Re-attempt replies stuck at `aiStatus: 'pending'` (tech-debt #8). Called by
**Cloud Scheduler**, and by an operator draining a backlog by hand.

This is the scoring pipeline's guarantee, not an optimization: the create-seam
trigger observes `pending` almost every time (Antiphony returns the post id long
before transcription finishes), so without this pass essentially nothing is
scored.

- **Body:** optional. `{ limit?: 1–500, concurrency?: 1–20 }`. Cloud Scheduler
  sends **no body**, which is explicitly supported — a 400 there would silently
  stall reconciliation. Unknown keys are rejected (`.strict()`) so a typo'd
  operator flag is loud rather than ignored.
- **Response:** `{ examined, scored, stillPending, unavailable, errors,
  notConfigured, durationMs }`
- **Rate limit:** none, deliberately — rate-limiting the sweep would mean
  silently skipping reconciliation passes. Bounded by batch size + concurrency
  instead; `runReplyEnrichment` is idempotent, so an overlapping pass is
  wasteful, not harmful.
- **Failure:** a thrown pass returns `500` so Scheduler records it and retries.
  Swallowing it would make a broken sweep indistinguishable from an idle one.

### Dev fixtures (emulator only)

#### `POST /api/v1/system/dev/users`
Create the Firebase Auth record and `users/{uid}` document for a **caller-named**
uid, if absent. Called by `apps/web`'s `/api/auth/dev-login` and
`/api/auth/e2e-login`.

Added 2026-08-15 closing `docs/tech-debt.md` § Drift #8: those two routes (and
`GET /api/seed`, deleted) reached Firestore and Firebase Auth directly through
`apps/web/src/lib/firebase/admin.ts`, which is now gone. `apps/web` has no
reachable Admin SDK at all, which is both what CLAUDE.md always specified and a
prerequisite for Phase C of `specs/future/cloudflare-migration.md` —
`firebase-admin` does not run on workerd.

- **Body:** `{ uid, handle?, displayName?, phoneNumber? }`. `uid` and `handle`
  become Firestore document ids, so both are validated for shape here as well
  as at the caller.
- **Response:** `{ uid, created }` — `created` reports whether this call wrote
  the `users/` document.
- **Rate limit:** **none**, deliberately. It is spent on every sign-in of a dev
  shortcut — Playwright provisions per test, and toggling between the free and
  pro fixtures to check a gate exhausts `write`'s 10-per-15-minutes in a couple
  of minutes, surfacing as an opaque 500 at the apps/web route. There is nothing
  to protect: the emulator gate means the only reachable Firestore is a
  disposable one, and every caller is already inside the trust circle.

`handle` selects between two fixture states, and the distinction is the one that
actually matters here:

| `handle` | Produces | Lands at |
| --- | --- | --- |
| given | Complete profile + `handles/{handle}` reverse index | the dashboard |
| omitted | **Unonboarded** — `users/{uid}` with `handle: ''` | `/onboard` |

The second is what `e2e-login` provisions, and it is the state production
actually creates: the BFF's signin path calls `ensureUserStub` the first time it
sees a uid. `(dashboard)/layout` keys the `/onboard` redirect on the empty
handle. Note there is deliberately **no** mode producing an Auth record with no
document — `requireProfile` bounces that to `/login`, and nothing in production
creates it.

> **This one is gated twice, and system-auth is the weaker gate.** `apps/web`
> holds the same `SYSTEM_AUTH_TOKEN` in production, so a shared secret alone
> would leave "create an account under any uid I name" one misrouted request
> from a real Firestore. The handler checks `isUsingEmulator()`
> (`VOXPOP_USE_EMULATOR`) **before doing any work** and answers `404` — not
> `403` — so a deployed BFF is indistinguishable from one where this route was
> never written.
>
> Writes are create-if-absent, never update. `tier` and its provenance belong to
> `seed-dev-data.mjs` and `setUserTier`; a login shortcut that rewrote the user
> doc would quietly reset the seeded `creator_pro` fixture and stop the "pro"
> half of every gate test from reproducing.

---

## Summary

| Method(s) | Path | Rate limit | Caller |
| --- | --- | --- | --- |
| `POST` | `/api/v1/system/replies` | `write` | apps/telephony |
| `GET` | `/api/v1/system/voicemail/routing` | `read` | apps/telephony, future Android app |
| `POST` | `/api/v1/system/audio/upload` | `write` | apps/telephony, future Android app |
| `GET` | `/api/v1/system/users/:uid` | `read` | apps/telephony |
| `POST` | `/api/v1/system/users/by-phone` | `write` | apps/telephony |
| `GET` | `/api/v1/call-forwarding/by-phone`, `/by-dedicated` | `read` | apps/telephony |
| `GET` | `/api/v1/system/connectors/:connectorType/config` | `read` | connector services |
| `POST` | `/api/v1/system/connectors/:connectorType/status` | `write` | connector services |
| `POST` | `/api/v1/system/rate-limit/check` | — | apps/web |
| `GET·PUT·DELETE` | `/api/v1/system/atproto-state/:key` | — | apps/web |
| `GET·PUT·DELETE` | `/api/v1/system/atproto-session/:key` | — | apps/web |
| `POST` | `/api/v1/system/auth/mint-session-cookie` | — | apps/web |
| `PUT` | `/api/v1/system/users/:uid/bluesky-identity` | — | apps/web |
| `POST` | `/api/v1/system/atproto/signin` | — | apps/web |
| `POST` | `/api/v1/system/enrichment/sweep` | — | Cloud Scheduler |
| `POST` | `/api/v1/system/dev/users` | none (see note) | apps/web (emulator only — 404s otherwise) |

Handlers live in `apps/vox-pop-api/src/adapters/inbound/rest/system-*.ts` plus
`connectors-system.ts`, `rate-limit-check.ts`, and `call-forwarding-lookup.ts`;
all are mounted in `apps/vox-pop-api/src/app.ts`.

> **Coverage as of 2026-07-28: complete.** Every route in the table above has a
> prose section. `system-voicemail.ts`, `system-audio-upload.ts`,
> `system-users.ts`, and `call-forwarding-lookup.ts` were all written up in this
> pass; the "catalogue is incomplete" caveat that used to sit here is resolved.
>
> Keep it that way. Because system routes are excluded from `/openapi.json` by
> construction, this page is their only documentation — a new system route
> written up nowhere is documented *nowhere*, not merely under-documented. The
> four above sat undocumented from Stream 4 F7 C until this pass for exactly
> that reason.
