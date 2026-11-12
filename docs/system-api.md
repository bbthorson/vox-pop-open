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

Every system endpoint is gated by `requireSystemAuth({ callers })`
(`apps/vox-pop-api/src/middleware/system-auth.ts`) — **shared-secret bearer
auth**, distinct from the user-auth used by the public surface.

```
Authorization: Bearer <that deployable's system-auth secret>
```

- The secret both **authenticates** the request and **identifies which
  deployable** made it. Each route names the callers it accepts; a valid secret
  belonging to a caller that route does not name is refused.
- Comparison is constant-time (defends against timing side-channels).

| Condition | Status |
| --- | --- |
| Valid secret, caller named by the route | passes to handler |
| Missing / malformed `Authorization` header | `401` |
| Secret matches no configured caller | `401` |
| Valid secret, caller **not** named by the route | `401` (deliberately identical) |
| No system-auth secret configured at all | `503` (fail-closed) |

The last two share a status and a body on purpose: a leaked telephony secret
must not be usable to map which routes it *would* have reached.

**End users must never reach these endpoints.** Several expose data or
privileges (mint a session for any uid, grant a paid tier, probe arbitrary
rate-limit keys, write identity records) that would be abusable with a user
token.

### Per-caller secrets

There were four callers and one secret. `apps/public` — the anonymous capture
surface — held a value that also minted creator sessions, granted paid tiers and
wrote AT Protocol OAuth state; `apps/telephony` held the same one behind
unauthenticated Twilio webhooks. Blast radius of any leak: everything.

The callers are now principals (`SYSTEM_CALLERS` in the middleware), each with
its own env var:

| Caller | Secret | Reaches |
| --- | --- | --- |
| `web` | `SYSTEM_AUTH_TOKEN_WEB` | session mint/refresh/revoke, the whole `atproto*` cluster, `users/:uid/bluesky-identity`, `rate-limit/check`, `dev/users` |
| `public` | `SYSTEM_AUTH_TOKEN_PUBLIC` | `rate-limit/check`, and nothing else |
| `telephony` | `SYSTEM_AUTH_TOKEN_TELEPHONY` | voicemail routing, `users/:uid` + `users/by-phone`, audio upload, `system/replies`, connector config/routing/status, call-forwarding lookups, `rate-limit/check` |
| `ops` | `SYSTEM_AUTH_TOKEN_OPS` | `users/:uid/tier` (`scripts/grant-tier.mjs`), the enrichment and TTL sweeps |

**Each caller falls back to the legacy `SYSTEM_AUTH_TOKEN` when its own var is
unset.** That is what makes this deployable in pieces rather than as a
four-Worker lockstep rotation: the route allowlist is enforced from the first
BFF deploy with no new secrets at all, and each caller narrows on its own
schedule. Sequence it by blast radius:

1. **`apps/public`.** `wrangler secret put SYSTEM_AUTH_TOKEN_PUBLIC` on
   `vox-pop-public` with a *fresh* value, then deploy. Its reach collapses to
   one route. No BFF change.
2. **`apps/telephony`.** Same, `SYSTEM_AUTH_TOKEN_TELEPHONY` on
   `vox-pop-telephony`. It can no longer reach `system/auth/*`,
   `users/:uid/tier` or `system/atproto*` — the point of the exercise, since its
   front door is an unauthenticated webhook.
3. **`ops`.** `SYSTEM_AUTH_TOKEN_OPS` on `vox-pop-api`, then update
   `scripts/grant-tier.mjs`'s operator env. (The sweeps run in the BFF's own
   `scheduled` handler and hold no copy.)
4. **`apps/web`.** `SYSTEM_AUTH_TOKEN_WEB` on `vox-pop-inbox`, last because it
   is the broadest caller and gains the least.
5. **Retire the legacy secret** once all four are on their own, by deleting
   `SYSTEM_AUTH_TOKEN` everywhere. Until then it remains a universal key, so it
   is the thing to rotate if any single Worker is suspected.

Each step is one `secret put` plus one deploy of one Worker, and none of them
can break another caller — which is the property the old flat secret did not
have (see § Rotating below).

### Rotating `SYSTEM_AUTH_TOKEN`

Every holder is a Cloudflare Worker, so a rotation is `wrangler secret put` on each
Worker that holds the value, which redeploys it. Prefer moving a caller onto its own
secret (above) over rotating the shared one: a per-caller secret rotates with one
`secret put` on the caller and one on the BFF, and the BFF accepts any configured
caller secret plus the legacy fallback at the same time.

The legacy shared value has no zero-downtime path — every consumer validates
against one string, so expect a window where AT Proto login and rate-limit checks
401. Roll, in one sitting:

| Consumer | Worker | Role | Command |
| --- | --- | --- | --- |
| BFF | `vox-pop-api` | validates | `npx wrangler secret put SYSTEM_AUTH_TOKEN --name vox-pop-api` |
| `apps/web` | `vox-pop-inbox` | sends — incl. the `atproto/callback` **login path** | `wrangler secret put` on that Worker |
| `apps/public` | `vox-pop-public` | sends | same |
| `apps/telephony` | `vox-pop-telephony` | sends | same |
| `scripts/grant-tier.mjs` | — (operator shell) | sends | update the operator's env |

The enrichment and TTL sweeps no longer hold a copy: they run in the BFF's own
`scheduled` handler (`apps/vox-pop-api/src/worker.ts`, crons in
`apps/vox-pop-api/wrangler.jsonc`) and call the sweep functions in-process.

Two lessons from the 2026-07-20 rotation (then on Cloud Run) still apply:

- **Strip the trailing newline when generating the value**
  (`head -c 32 /dev/urandom | base64 | tr -d '\n'`). `requireSystemAuth` trims
  the configured value, but store exactly the token anyway. The minimum length is 32.
- **Never paste command output that echoes headers into a shared channel** —
  the old token leaked through a CLI that printed the updated resource with its
  `Authorization` header.

Remove the old value only once every consumer is verified on the new one.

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
user session — e.g. a Twilio SIP inbound call resolved to a uid via
`/api/v1/call-forwarding/by-phone`, followed by a recording upload. The channel
service trusts its own ingress and drives the canonical write through the BFF.

- **Rate limit:** `write`
- **Caller:** `telephony` only.
- **Body:** `{ authorUid: string, parentPostId: string, text?: string, embed?: AudioEmbed }`
  — text or an audio embed is required; `embed` carries the `BlobRef` from
  `POST /api/v1/system/audio/upload`.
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

#### `PUT /api/v1/system/connectors/:connectorType/routing`
Write the connector-owned settings for an owner. **Rate limit:** `write`.
- **Body:** `{ ownerId: string, settings: Record<string, unknown> }` — shallow-merged
  onto the stored settings; an **upsert**, so this is the write that establishes
  a telephony config (the connector does its Twilio lookup and provisioning
  first, then persists once).
- Changing `settings.phoneNumber` **resets verification** (`verificationStatus`
  back to `pending`, attempts to 0) and sets `enabled: false`.
  `verificationStatus: 'verified'` is a claim about one number — that a call
  placed to it came back to us — and the reverse index requires it, so carrying
  it across a number change would route a number nobody has proven anything
  about. Re-writing the same number keeps its verification.

The same argument that keeps `status` off the user-facing writes applies to the
part of `settings` that decides where a call goes. `SYSTEM_OWNED_SETTINGS` in
`@vox-pop/hosted` lists them per connector — for telephony `phoneNumber`,
`voxpopNumber`, `tier`, `twilioNumberSid` — and `PUT`/`PATCH
/api/v1/connectors/:type/config` **403** on any of them. They were writable
there until 2026-09-05, which meant a signed-in user could put another user's
forwarded number in their own config and take delivery of that user's inbound
calls; migration 0007 adds the unique indexes that stop a duplicate at the row.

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
  - `429 { success: false, error: { message, code: 'rate_limited' }, requestId }`
    — also returned on per-bucket contention.

### AT Protocol OAuth — state store

#### `GET|PUT|DELETE /api/v1/system/atproto-state/:key`
Backs apps/web's `@atproto/oauth-client-node` **stateStore** adapter, letting
apps/web drop `firebase-admin`. Postgres table `atproto_oauth_states`,
one row per in-flight OAuth flow.

- **`GET`** — fetch state; `404` if missing or expired. **TTL enforced on read**
  (~10 min): an expired row is deleted as a side effect, then `404`.
- **`PUT`** — `{ state: <opaque JSON> }`, stamps `createdAt`. The state shape is
  owned by `@atproto/oauth-client-node` and treated as opaque server-side.
- **`DELETE`** — idempotent (`200` even if the key is missing).

### AT Protocol OAuth — session store

#### `GET|PUT|DELETE /api/v1/system/atproto-session/:key`
Backs apps/web's `@atproto/oauth-client-node` **sessionStore** adapter.
Postgres table `atproto_oauth_sessions`, keyed by the user's AT Proto DID.
**No TTL** — DPoP sessions are long-lived and refreshed on demand; a user
disconnecting their identity `DELETE`s the row.

- **Encryption boundary:** the payload (DPoP keypairs + refresh tokens) is
  encrypted client-side by apps/web with `SESSION_ENCRYPTION_KEY` (AES-256-GCM)
  before `PUT`. **The BFF never sees plaintext and never holds the key.**
- **`PUT`** — `{ ciphertext: string }` (presence + string only; format opaque).

### AT Protocol OAuth — replier handoff

#### `PUT /api/v1/system/atproto-handoff/responder/:code`
Written by apps/web's callback in `login-responder` mode: a replier on the
capture surface signed in with AT Protocol. Body `{ uid, verifier }`; Postgres
table `atproto_responder_handoffs`, 120-second TTL, single-use. It parks a uid,
never a credential. There is no system consume: apps/public redeems the code at
the public `POST /api/v1/auth/atproto/responder`, which mints the responder
session (`specs/auth-architecture.md` § Replier AT Protocol sign-in).

### Auth — session minting

#### `POST /api/v1/system/auth/session`, `/session/refresh`, `/session/revoke`
Issue, renew and revoke the BFF-signed session JWT + refresh token
(`apps/vox-pop-api/src/adapters/inbound/rest/system-auth-mint.ts`). Caller: `web`
only — the AT Protocol callback at login, and middleware at refresh. The cookie
is still *set* by apps/web, because `Set-Cookie` is per-origin (see
`specs/auth-architecture.md` § Cross-Origin Topology).

The Firebase-era `POST /mint-session-cookie` (ID token → session cookie) is
gone: identity phase 2 replaced the Firebase session cookie with this JWT.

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
by DID, or creates a new user row with an auto-derived handle, and answers
with the uid. It issues no credential; apps/web mints the session through
`/system/auth/session`.

- **Body:** `{ did: string, handle: string }`
- **Response:** `{ uid: string, isNewUser: boolean }`

---

### Reply enrichment — reconciliation sweep

#### `POST /api/v1/system/ttl/sweep`
Garbage-collect expired rows in the TTL'd tables (`refresh_tokens`,
`atproto_oauth_states`, `atproto_handoff_codes`, `rate_limits`,
`pending_uploads`, `idempotency_keys`), and the staged blobs behind expired
pending uploads. **Rate limit:** none.

The manual door. The scheduled one is a **Cron Trigger** on the Worker
(`wrangler.jsonc` § triggers, hourly at :07), dispatched by `worker.ts`'s
`scheduled` handler on `controller.cron`.

That trigger is new as of 2026-09-05, and its absence was the bug: Cloud
Scheduler drove this route on Cloud Run, no scheduler survived the move to
Workers, `wrangler.jsonc` had one cron line, and `scheduled()` took no argument
and ran only the enrichment sweep. So `runTtlSweep` had no caller and the tables
above grew without bound. Nothing could surface it — every read re-checks the
clock, so an uncollected row is never *used*, which is the same property that
makes a sweep safe to be late.

##### R2 lifecycle — the half that is not in this repo

`pending_uploads` is a row **and** a staged object under `pending/` in
`vox-pop-staged-audio`. The sweep now deletes both, but three classes of object
are structurally out of its reach: bytes written before their row insert failed,
objects whose delete errored (the row is already gone, so nothing retries), and
everything orphaned while the sweep had no caller. The bucket's own rule is what
collects those. It is not settable from `wrangler.jsonc` — the BFF's R2 token is
scoped to Object Read & Write, deliberately, so it cannot configure a bucket —
so apply it once:

```sh
npx wrangler r2 bucket lifecycle add vox-pop-staged-audio \
  --name expire-pending --prefix pending/ --expire-days 1
```

One day is generous against `PENDING_UPLOAD_TTL_MS`: anything still there a day
later is unbindable by definition, because the row that could bind it has
expired.

#### `POST /api/v1/system/enrichment/sweep`
Re-attempt replies stuck at `aiStatus: 'pending'` (tech-debt #8). The manual
door, for an operator draining a backlog by hand. The scheduled pass is a **Cron
Trigger** on the Worker (every 30 minutes), dispatched in-process by `worker.ts`'s
`scheduled` handler rather than through this route. (Until the move to Workers,
Cloud Scheduler called this route.)

This is the scoring pipeline's guarantee, not an optimization: the create-seam
trigger observes `pending` almost every time (Antiphony returns the post id long
before transcription finishes), so without this pass essentially nothing is
scored.

- **Body:** optional. `{ limit?: 1–500, concurrency?: 1–20 }`. **No body** is
  explicitly supported (it is how the old scheduler called it) — a 400 there would silently
  stall reconciliation. Unknown keys are rejected (`.strict()`) so a typo'd
  operator flag is loud rather than ignored.
- **Response:** `{ examined, scored, stillPending, unavailable, errors,
  notConfigured, durationMs }`
- **Rate limit:** none, deliberately — rate-limiting the sweep would mean
  silently skipping reconciliation passes. Bounded by batch size + concurrency
  instead; `runReplyEnrichment` is idempotent, so an overlapping pass is
  wasteful, not harmful.
- **Failure:** a thrown pass returns `500` so the caller sees it.
  Swallowing it would make a broken sweep indistinguishable from an idle one.

### Antiphony webhooks (signature-auth, not system-auth)

#### `POST /api/v1/webhooks/antiphony`
The receiver for Antiphony's signed webhooks (`stage.settled`, `post.deleted`,
`remote.gone`, `remote.changed`, `remote.recheck_requested`; schemas
re-exported in `packages/shared/types/webhooks.ts`). Handler:
`apps/vox-pop-api/src/adapters/inbound/rest/antiphony-webhook.ts`.

**A second exception to the conventions above.** It is not under `/system/`
and has **no `requireSystemAuth()`**: Antiphony holds no system token. The only
authentication is the HMAC-SHA256 in `X-Antiphony-Signature: sha256=<hex>`,
over the raw body bytes, keyed by **`ANTIPHONY_WEBHOOK_SECRET`** (a Worker
secret, at least 32 characters, the same value configured as this tenant's
webhook secret on Antiphony). `X-Antiphony-Timestamp` and
`X-Antiphony-Event-Id` are not signed and decide nothing; staleness is judged
from `occurredAt` in the signed body.

**Webhooks only accelerate the pull.** Delivery is at most three attempts,
unordered, never redelivered, so an event is a hint to re-read the post from
Antiphony, never a record of state. A `transcribe` settle on a hosted reply
re-runs `runReplyEnrichment` (the same function as the create seam and the
sweep above); a `post.deleted` runs the idempotent `deletePostAppState`; remote
events and remote-post settles are acknowledged and ignored until org remote
posts exist.

| Condition | Status |
| --- | --- |
| Secret unset or under 32 characters | `503`, nothing read |
| Body over 64 KB | `413` |
| Signature missing or wrong | `401` |
| Body not JSON | `400` `invalid_json` |
| `type` not one this build knows | `200`, ignored (event types are additive) |
| Known `type`, body fails its schema | `400` `validation_failed` |
| `occurredAt` over 10 minutes old / over 2 minutes ahead | `400` `webhook_stale` / `webhook_future` |
| Accepted | `202`; the work runs after the response |

- **Rate limit:** none, deliberately. Every request comes from Antiphony, so a
  per-IP bucket is one bucket for the whole platform, and a 429 is retried.
  The body cap bounds what an unsigned request can cost.
- **Failure:** the response has already gone when the work runs, so a failure
  there is logged, never surfaced; the sweep catches what it dropped.

### Dev fixtures (emulator only)

#### `POST /api/v1/system/dev/users`
Create the `users` row (and `handles` reverse index) for a **caller-named**
uid, if absent. Called by `apps/web`'s `/api/auth/dev-login` and
`/api/auth/e2e-login`.

Added 2026-08-15 closing Drift #8 (now in `docs/archive/tech-debt-resolved-2026H2.md`): those two routes (and
`GET /api/seed`, deleted) reached Firestore and Firebase Auth directly through
`apps/web/src/lib/firebase/admin.ts`, which is now gone. `apps/web` has no
reachable Admin SDK at all, which is both what CLAUDE.md always specified and a
prerequisite for Phase C of `specs/future/cloudflare-migration.md` —
`firebase-admin` does not run on workerd.

- **Body:** `{ uid, handle?, displayName?, phoneNumber? }`. `uid` and `handle`
  become primary keys (historically Firestore document ids), so both are
  validated for shape here as well as at the caller.
- **Response:** `{ uid, created }` — `created` reports whether this call wrote
  the `users` row.
- **Rate limit:** **none**, deliberately. It is spent on every sign-in of a dev
  shortcut — Playwright provisions per test, and toggling between the free and
  pro fixtures to check a gate exhausts `write`'s 10-per-15-minutes in a couple
  of minutes, surfacing as an opaque 500 at the apps/web route. There is nothing
  to protect: the emulator gate means the only reachable database is a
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
> from the production database. The handler checks `isLocalDevStack()`
> (`VOXPOP_LOCAL_DEV`) **before doing any work** and answers `404` — not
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
| `PUT` | `/api/v1/system/connectors/:connectorType/routing` | `write` | connector services |
| `POST` | `/api/v1/system/connectors/:connectorType/status` | `write` | connector services |
| `POST` | `/api/v1/system/rate-limit/check` | — | apps/web, apps/public, apps/telephony |
| `GET·PUT·DELETE` | `/api/v1/system/atproto-state/:key` | — | apps/web |
| `GET·PUT·DELETE` | `/api/v1/system/atproto-session/:key` | — | apps/web |
| `POST` | `/api/v1/system/auth/mint-session-cookie` | — | apps/web |
| `PUT` | `/api/v1/system/users/:uid/bluesky-identity` | — | apps/web |
| `POST` | `/api/v1/system/atproto/signin` | — | apps/web |
| `POST` | `/api/v1/system/enrichment/sweep` | — | `ops` (manual; the cron runs it in-process) |
| `POST` | `/api/v1/system/ttl/sweep` | — | `ops` (manual; the cron runs it in-process) |
| `PUT` | `/api/v1/system/users/:uid/tier` | `write` | `ops` (`scripts/grant-tier.mjs`) |
| `POST` | `/api/v1/webhooks/antiphony` | none (see note) | Antiphony (HMAC signature, not system-auth) |
| `POST` | `/api/v1/system/dev/users` | none (see note) | apps/web (emulator only — 404s otherwise) |

The **Caller** column is not documentation of intent — it is the `callers` list
each route passes to `requireSystemAuth()`, and anything else is refused. Keep
the two in step.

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
