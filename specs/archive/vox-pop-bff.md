# Vox Pop BFF — `apps/vox-pop-api`

> **Status:** proposed (Phase A of the Stream 4 migration) · **Scope:** private
> `vox-pop` monorepo. Companion: [`antiphony-roadmap.md`](./antiphony-roadmap.md)
> (Stream 4), [`data-separation.md`](./data-separation.md) (§5 tier-2 services),
> [`plan-d-repo-split.md`](./plan-d-repo-split.md) (the BFF is the "composition
> layer that stays in the product monorepo longest").

## Why

Today `apps/core-api` does **double duty**: it serves both the **Antiphony
platform** surface (`posts`, `audio`, `atproto` identity, `resolve`) and the
**Vox Pop app** surface (`connectors`, `organizations`, `screening`,
`notifications`, …) from one process. Antiphony is now its own deployed service
(`api.antiphony.dev`), so the app surface needs to come out into a Vox Pop-owned
API that *calls* Antiphony rather than co-habiting with it.

This API is a **BFF / composition layer**: the single origin `apps/web` (and
future clients) talk to. It owns Vox Pop's own app data directly and reaches
out to Antiphony + connectors + (later) third-party enrichment.

## The three boxes

```
[apps/web]  ──►  [apps/vox-pop-api  (BFF, NEW)]  ──HTTP──►  api.antiphony.dev
   client          owns Vox Pop app data:                   (Antiphony service)
                   connectors, organizations,                     ▲
                   screening, notifications,            served by │ (one-way mirror)
                   channels, app-enrichment              [apps/core-api]  ← stays in
                          │                               = the Antiphony impl;     repo as
                          ├──HTTP──► apps/telephony        imports @antiphony/core   Antiphony's
                          ├──HTTP──► apps/relationships                              source of
                          └──HTTP──► 3rd-party enrichment                            truth (for now)
```

- **`apps/core-api` *is* Antiphony.** Not a client of it — the implementation
  that owns posts/audio/transcript Firestore logic and (via the public mirror)
  deploys to `api.antiphony.dev`. It stays in this repo as Antiphony's
  source-of-truth until the Stream 2 repo carve-out; it is trimmed to **platform
  routes only**.
- **`apps/vox-pop-api` (BFF) calls, never replicates.** Owns Vox Pop's own
  Firestore collections directly (connectors/orgs/screening/…) **and** calls
  `api.antiphony.dev` over HTTP for posts/audio. It is *not* a thin stateless
  gateway — it keeps `firebase-admin` for the data it owns.
- **`apps/web`** is a pure HTTP client of the BFF for app traffic. The BFF
  **composes** (not bare-proxies) Antiphony posts + app-enrichment + prompt/reply
  rules server-side. Two carve-outs go direct: audio **bytes** (FE → CDN via
  signed URLs) and **public embeds** (may read Antiphony directly). See
  [`stream4-forward-plan.md`](./stream4-forward-plan.md) § Target architecture.

## The dependency boundary (the load-bearing rule)

| Package | Who may import | Why |
|---|---|---|
| **`@antiphony/shared`** (contracts/zod/types) | **anyone**, incl. the BFF | Just the wire contracts; the BFF needs them to type HTTP responses |
| **`@antiphony/core`** (domain services + ports) | **only Antiphony's own deploy** (`apps/core-api`) | The *implementation*; importing it runs Antiphony's data layer in-process = replication |

**Rule: `apps/vox-pop-api` may depend on `@antiphony/shared`, never
`@antiphony/core`.** Enforced by an ESLint `no-restricted-imports` boundary,
the same mechanism that bans `firebase-admin` in `packages/core`. This is the
identical pattern `apps/relationships` already follows (it imports
`@antiphony/shared` + `@vox-pop/hosted`, never `@antiphony/core`).

Consequence: the app-layer **domain services** currently misfiled in
`@antiphony/core` (`packages/core/services/{organizations,screening,
connector-config,call-forwarding,rss}.ts`) must **relocate to `@vox-pop/hosted`**
(the existing home for app-layer storage-agnostic services — it already hosts
the relationships domain). This purifies `@antiphony/core` down to genuine
platform services (audio-posts, hydration, atproto-lexicon, storage, actor
identity) — a wanted side effect.

## Route-ownership split

> **⚠️ Partly superseded** by [`stream4-forward-plan.md`](./stream4-forward-plan.md)
> § F7. The "Stays in `apps/core-api` (Antiphony platform)" list below assumed
> `apps/core-api` *was* Antiphony's in-repo source of truth. Antiphony has since
> graduated to its own repo + project (`antiphony-core` / api.antiphony.dev), so
> **nothing platform stays in this repo** — the entire `apps/core-api` surface
> (incl. `audio`/`resolve`/`atproto`) is legacy and retired at F7. The lists
> below are still accurate as the record of what the *app* owns (the "Moves"
> list), which is what actually shipped in A3.

Each **moving** route is a three-layer lift, mirroring `apps/relationships`:
1. handler `apps/core-api/.../inbound/rest/X.ts` → `apps/vox-pop-api/.../rest/X.ts`
2. binding `apps/core-api/.../outbound/firebase/X-dependencies.ts` → BFF
3. service `packages/core/services/X.ts` (`@antiphony/core`) → `packages/hosted/services/X.ts` (`@vox-pop/hosted`)

### Stays in `apps/core-api` (Antiphony platform)
- `posts`, `audio` (+ `audio/upload`, `audio/upload-pending`)
- `resolve` (handle → actor/org, public identity projection)
- `atproto` (disconnect) + `system/atproto-*`, `system/auth` (mint),
  `system/users` (bluesky identity)
- `users` **basic actor-identity reads** — discovery list, `handles`,
  `GET /:handle` (basic projection). *See judgment call below.*

### Moves to `apps/vox-pop-api` (Vox Pop app)
- `connectors` (+ `system/connectors`) — connector control-plane
- `organizations`
- `notifications` (FCM token register/disable)
- `screening` (`users/me/screening`)
- `users/me/channels` (channels read-model)
- `users-actions` (`switch-org`, `badges/read`)
- `call-forwarding` (system-auth reverse-index for `apps/telephony`)
- `system/rate-limit` (rate-limit check utility)
- **app-enrichment** (sentiment / socialVideo / CRM `notes` / counts — the
  `ReplyEnrichmentRecord` cluster, moved out of `@antiphony/shared` here)

### Deleted in this migration (legacy prompt/reply — Stream 4 Phase 5)
- `prompts`, `prompts/public`, `prompts-replies`, `replies`, `replies-feed`,
  `replies-search`, `users-prompts`, `system/replies`, `feeds` service.
  Don't agonize over their placement — they're being removed once `audio.post`
  is authoritative.

## Judgment calls (ratify before moving files)

1. **`users/*` is genuinely split.** Basic *actor identity* (`GET /users`,
   `/handles`, `/:handle` basic projection, and the `getUsersByIds →
   ProfileViewBasic` that Antiphony hydration depends on) is **platform** — it
   stays. The **fat owner profile** (`users/me`: PII, orgs, audience, badges)
   and `users/:handle/profile` (prompts-with-replies aggregation) are **app** —
   they move to the BFF. *Recommendation:* split the file — keep the actor-basic
   reads in core-api's `users`, move the `users/me` owner surface to the BFF.
   The profile aggregations are also legacy-prompt-coupled and get reworked in
   the read-repoint phase anyway. **DECIDED → Stance A** (see "Identity
   ownership" below): the BFF fronts the *entire* client-facing `/users`
   surface; Antiphony keeps actor identity as a hydration-internal detail only.
2. **`rss/parse`** is documented as an "open-core utility" but is only used by
   Vox Pop onboarding. *Recommendation:* move to the BFF (it's an app feature);
   re-expose from Antiphony later only if a platform consumer appears.
3. **`resolve`** mixes user + org resolution; orgs are app-layer. *Recommendation:*
   keep `resolve` on Antiphony for the **actor** case; the BFF composes org
   resolution on top (or the BFF owns `resolve` entirely and calls Antiphony for
   the actor half). Lean: BFF owns `resolve`, since org is app.

## Identity ownership (decided)

**Antiphony does not require an AT Protocol account, and PII never crosses into
it.** The seam:

- **Antiphony owns a minimal, PII-free actor:** a stable `authorId` (required),
  optional `authorDid`/`handle`, `displayName`. Just enough to attribute a post
  to "who said this." The data model already supports this — `authorDid` is
  optional, `ActorProfile` needs no DID, `ProfileViewBasic.handle` may be null.
- **Vox Pop (BFF) owns the full identity:** the account, PII (phone/email),
  settings, org membership, and the "who is this person *really*" contact/CRM
  resolution — i.e. the existing **people-enrichment / `apps/relationships`**
  layer (`PersonEnrichmentRecord`, identity-merge over canonical people).
- **Worked example:** a phone-only responder (no atproto) leaves an audio reply.
  Antiphony stores the `audio.post` under an opaque `authorId`. The phone number
  and the contact identity stay in Vox Pop's enrichment, keyed to that same
  author. **The number never travels to Antiphony.**
- **Direction of the actor feed:** the end-state is Antiphony has its **own**
  PII-free actor store, *fed by* Vox Pop — NOT Antiphony reading Vox Pop's
  PII-laden `users` collection. (Stream 2 forces this anyway: once Antiphony is
  a separate deploy it can't read Vox Pop's Firestore.) **Phase A interim:** the
  hydrator's current read-projection (`getAuthorsByIds → toProfileViewBasic`,
  which strips PII at read time) is acceptable as a stopgap; the BFF must NOT be
  built assuming a shared identity store.

This is why the client-facing `/users` surface belongs entirely to the BFF
(Stance A): the BFF is the identity owner; Antiphony's actor is an internal
attribution detail.

## What's genuinely new vs lift-and-shift

- **New (small):** an **Antiphony HTTP client** in the BFF (`@antiphony/shared`
  types + a thin fetch wrapper to `ANTIPHONY_API_BASE_URL`), replacing the
  handful of call sites where app routes currently reach canonical posts/audio
  directly. Plus the ESLint import-boundary rule and the new app scaffold.
- **Lift-and-shift (most of it):** route handlers, firebase bindings, and domain
  services move wholesale. Scaffolding (Hono factory, `request-id` → CORS →
  routes → `onError`, error-envelope, pino logger, rate-limit, idempotency,
  auth middleware) is copied from `apps/core-api` / `apps/relationships`.

## Phasing

**Phase A — stand up the BFF (this spec). ✅ complete** except backend
provisioning (see forward-plan F0). Independently green at each step.

- **A1. ✅** Scaffold `apps/vox-pop-api` from the `apps/relationships` template
  (package.json, esbuild, tsconfig, eslint with the `@antiphony/core` ban, app
  factory, middleware, `apphosting.yaml`). Empty route surface; `/health`. (#684)
- **A2. ✅** Relocate app-layer domain services `@antiphony/core` → `@vox-pop/hosted`
  (organizations, screening, connector-config, call-forwarding; rss retired). (#685, #686)
- **A3. ✅** Move routes + bindings into the BFF, one family per PR (connectors →
  organizations → notifications → screening/channels → users-actions →
  call-forwarding/rate-limit). Deleted each from core-api as it landed. (#687–#692)
- **A4. ✅** Antiphony HTTP client (`antiphony-client.ts`), bootstrapped with the
  organizations family for the 2 legacy-coupled org reads. (#688)
- **A5 part 1. ✅** Repointed `apps/telephony` at the BFF (`service: 'voxpop'`
  selector: forwarding.ts → BFF, ivr-service.ts → platform) + added the BFF's
  missing `SYSTEM_AUTH_TOKEN`. (#693)
- **A5 part 2 → F0 in the forward plan:** provision the `vox-pop-api` App Hosting
  backend. **Do NOT** add the BFF to any public mirror `SUBTREES` (closed
  app-layer).

**Phase B and original Stream 4 phases 1–5 are SUPERSEDED** by
[`stream4-forward-plan.md`](./stream4-forward-plan.md). Product is single-user +
nuke-able and the front-ends are being reworked, so we drop the careful data
migration and legacy-view preservation: the BFF **composes** greenfield
prompt/reply views over Antiphony `/posts` + app-enrichment, the write surface is
just **create-prompt + create-reply**, data is **one-time-seeded** (not
migrated), and `apps/core-api` is **retired**, not kept as apps/web's origin. See
that doc for the F0–F7 forward phases.

## Open decisions

- [x] **BFF package name** → `@vox-pop/api` (workspace dir `apps/vox-pop-api`).
- [x] **`users/*`** → Stance A (BFF fronts all client-facing `/users`). See
      "Identity ownership".
- [x] **Identity seam** → Antiphony = PII-free actor (no DID required); Vox Pop
      owns full identity + PII + contact resolution; PII never crosses to
      Antiphony. Interim: hydrator read-projection ok. See "Identity ownership".
- [x] **`rss`** → retired entirely (#686), not moved.
- [x] **FE topology** → app traffic goes **through the BFF** (not FE-talks-to-both);
      audio bytes go **FE → CDN** via signed URLs; **public embeds may read
      Antiphony directly**. See `stream4-forward-plan.md` § Target architecture.
- [x] **Proxy vs compose** → **compose** (merge Antiphony post + app-enrichment +
      prompt/reply rules server-side). The prompt-vs-reply rules are app policy and
      belong in the BFF, which settles this.
- [ ] `resolve` ownership (→ BFF owns, calls Antiphony for the actor half) — still
      to ratify when the read layer (forward-plan F2) is built.
- [ ] Antiphony auth: how the BFF authenticates to `api.antiphony.dev`
      (service token vs forwarded user bearer) — affects multi-tenant `originAppId`.
      Tracked as forward-plan **F1**.
