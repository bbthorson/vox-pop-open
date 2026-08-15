---
status: active
last_validated: 2026-08-11
---

# Data Separation: A Three-Tier Hub-and-Spoke Architecture

> **Status:** Active. Codifies the architectural model for *what goes where* in the Vox Pop codebase. Companion to [`architecture.md`](architecture.md) (server-side topology) and [`archive/decoupling-migration.md`](archive/decoupling-migration.md) (the migration that got us here).
> **Owner:** Brad.
> **Supersedes:** the former `drafts/apps-web-service-shim-retirement.md` draft (since deleted; in git history) — its "pure-HTTP apps/web" target is wrong, see §10.

---

## 1. Principle

**The system is a hub-and-spoke: the standalone Antiphony service (api.antiphony.dev) is the canonical record store at the hub. Doors are channel-specific producers. Enrichments are derived-data producers. The Hono BFF (apps/vox-pop-api) acts as the gateway. Clients are readers.**

Three tiers, each with a clear role:

| Tier | What it owns | Open-source? |
|---|---|---|
| **Tier 1 — Antiphony** | Canonical records: posts, public profiles. Identity primitives. Visibility rules. The minimum surface required for an open-source instance. | ✅ open (at `bbthorson/antiphony`) |
| **Tier 2 — hosted services & BFF** | (a) **BFF Gateway** — composite read/write gateway. (b) **Doors** — channel-specific adapters that translate inbound input into canonical writes. (c) **Enrichments** — derived/computed data over canonical records. | ❌ commercial |
| **Tier 3 — clients** | UI surfaces that read composed views from the BFF (dashboard, public prompts, embed widget, mobile app). | mixed |

Replaces the earlier "primitive + apps/web enrichment" two-tier framing, which conflated *doors* (input adapters) with *enrichments* (derived processors) and put both in apps/web.

---

## 2. The Doors Abstraction

A **door** is anything that converts channel-specific input into a canonical write. In the target architecture, doors route their writes to the BFF (`apps/vox-pop-api`), which enforces app policy and then calls Antiphony's write API. The reply-creation pathway is intentionally omni-channel — multiple doors funnel into the same hub.

Today and near-term:

| Door | Channel | Identity proof | Physical location |
|---|---|---|---|
| **Web** | Browser records audio | Session cookie / AT Protocol OAuth (dashboard); responder SMS/OTP (public) | Split: creator dashboard recording UI in apps/web; public audience recording UI in apps/public. Both POST to the BFF's post endpoint. |
| **Embed** | Browser on a third-party website embeds a recorder | Anonymous / guest / per-prompt token | apps/embed (Vite SPA at `embed.voxpop.audio`); apps/web `?mode=embed` retained for backcompat |
| **Phone (IVR)** | Caller dials a Twilio number, leaves a voicemail | Phone number + optional CNAM | apps/telephony (Hono service; PR-E3 + PR-E4 shipped) |
| **Mobile** | Mobile app user records audio | Session cookie / AT Protocol OAuth | apps/mobile |
| **API** (future) | Programmatic POST | Bearer token | The BFF, or Antiphony itself |

### Why the abstraction matters

1. **Heterogeneous identity proofs converge on one record contract.** Every door has its own way to identify the replier (session, phone, anonymous-with-attribution, bearer token). The BFF's `POST /api/v1/posts` accepts a normalized reply payload, regardless of door, before writing to Antiphony. Each door owns its own identity-proof step.

2. **Logical doors don't always need a physical service.** The web door is mostly frontend code + a BFF endpoint — no middleware layer. The phone door is a real backend service because Twilio is a real backend protocol. Don't reify every door into its own deployable; only when channel infrastructure demands it.

3. **Doors are an extension point.** Adding a Discord bot, a kiosk integration, an SMS-only reply path = "write a new door that produces canonical post records." Open-source story: self-hosters can run whichever doors they want; the canonical store is the same.

---

## 3. The Decision Matrix

When deciding where a new endpoint or service belongs, ask in order:

1. **Is it a canonical record write** (creating/updating prompts, replies, public profile fields)? → Antiphony (tier 1 at `api.antiphony.dev`).
2. **Is it channel-specific input that produces a canonical record write** (Twilio webhook, embed-widget submission, mobile recorder)? → a *door* (tier 2 if real backend, tier 3 if mostly frontend).
3. **Is it derived/computed state over canonical records** (transcription, AI tags, search indices, CRM notes, identity merges, billing state)? → an *enrichment* (tier 2, async via Hono BFF `apps/vox-pop-api` OR synchronous via `apps/<service>/`).
4. **Is it a read/render surface** for the creator or audience? → a *client* (tier 3, usually apps/web or apps/mobile).

### Quick reference

| Concern | Tier | Location |
|---|---|---|
| Post records, public profiles | 1 | `api.antiphony.dev` |
| Handle resolution, identity primitives | 1 | `api.antiphony.dev` |
| Visibility rules | 1 | `api.antiphony.dev` |
| Twilio webhooks (IVR phone door) | 2 | `apps/telephony` |
| Embed widget door | 3 | `apps/embed` (widget served at `embed.voxpop.audio`) |
| Transcription, denoising, AI tags | 2 (async) | `apps/vox-pop-api` (BFF) |
| CRM notes/tags, identity-merge state | 2 | `apps/vox-pop-api` (BFF), served from `enrichments/people/items` |
| Contact-sync, phone-replier mapping | 2 | `apps/vox-pop-api` (BFF) — future (Phase-2) |
| Push token registration | 2 | `apps/vox-pop-api` (BFF) |
| Billing / subscription state | 2 | `apps/billing/` (future) |

---

## 4. Enrichments

An **enrichment** is anything that computes derived state from canonical records — transcription, denoising, AI tags, CRM notes, identity-merge state, search indices, social-video generation. Enrichments are always *post-record*, never *pre-record*.

### Async/event-driven by default

Enrichments fire from events or Firestore triggers when a new record lands in Antiphony. They never block a door's response to the caller/replier. The door's job ends when the write to the BFF is accepted; enrichers pick up from there.

```
Door (e.g., phone) → BFF: POST /api/v1/posts → 200 to door
                              │
                              ├── (Write post to Antiphony)
                              └── (Trigger async enrichments: transcript/AI/etc.)
```

This is the AT Protocol PDS → AppView pattern: write canonical record, broadcast event, derive state asynchronously.

### Storage: Separate Datastores

The canonical records (posts, profiles) are stored in Antiphony's central database. Derived app-specific data lives in Vox Pop's local `vox-pop-simple` Firestore database under namespaced collections, keyed by the parent record's URI/ID.

```
Antiphony Database (api.antiphony.dev)
└── posts/                                       ← canonical posts (prompts + replies)

Vox Pop Firestore (project: vox-pop-simple)
├── users/                                       ← canonical users/members
├── organizations/                               ← organizations
└── enrichments/
    ├── replies/items/{postId}                   ← derived (tier 2 app-enrichments: sentiment, summary)
    └── people/items/{viewerUid}_{targetUid}     ← derived CRM notes/tags + merge aliases
```

**On the `items/` segment:** Firestore paths strictly alternate `collection/doc/collection/doc/...`. The `enrichments/` prefix is a logical namespace; under it we need a doc-level partition (`replies`, `people`, …) and then an `items` sub-collection to hold the actual records. `enrichments/replies/{id}` (3 segments) isn't a valid Firestore path because `replies` would need to be a doc, not a collection. The `items/` segment is the necessary collection slot so the path resolves as `enrichments` (collection) → `replies` (doc) → `items` (collection) → `{id}` (doc).

**Why this separation:**

- **Schema purity** — Antiphony's documents contain only core fields. Self-hosters running just core-api see clean records with no phantom app-specific fields.
- **Security rules** scope Vox Pop's `/enrichments/**` to a hosted-service-account claim.
- **Cascade-on-delete** — when a post is deleted in Antiphony, a deletion event triggers a cleanup of its app-enrichments in the Vox Pop database.

### Read path

Tier-3 clients (web dashboard, mobile app) fetch views through the BFF (`apps/vox-pop-api`). The BFF handles fetching the canonical records from Antiphony over HTTP, reading app-enrichments from the local Firestore, and merging them into unified views.

---

## 4. Clients (Tier 3)

Clients are read-side surfaces that render views. Each client may also embed a *door* — these are different roles, and it's worth being explicit:

| Client | Role: client | Role: door |
|---|---|---|
| apps/web dashboard | Renders creator's data (posts, people) from the BFF | Web door: creator's audio-recording UI |
| apps/public | Renders public prompt pages from the BFF (audience-facing) | Web door: public audience recording UI |
| apps/mobile | Renders feed, prompt detail, people list | Mobile door: mobile audio recorder |
| apps/embed/ (shipped PR #450) | n/a (it's a door, not a viewer) | Embed door: iframe loaded by third-party sites |
| Future third-party AT Proto clients | Read Antiphony directly | (depends on the client) |

**Clients only read from the BFF.** They never write directly to Firestore. Writes go through the BFF's REST API (which wraps Antiphony writes and hosted service state like CRM notes).

**Public pages and the dashboard are separate Next.js apps** — the public capture surface is in `apps/public` (served at `prompts.voxpop.audio`), leaving `apps/web` as the inbox/dashboard only (`inbox.voxpop.audio`). Splitting isolates their runtime dependencies and keeps the public app Firebase-admin-free (shared UI/data/auth seams live in `@vox-pop/ui`, `@vox-pop/bff-client`, `@vox-pop/web-auth`).

**Embed widget is served at `embed.voxpop.audio`** (Vite SPA at `apps/embed/`).

---

## 5. Directory Layout

```
apps/
├── vox-pop-api/        tier 2 — Hono, BFF composition gateway. Connects to api.antiphony.dev
│                              and local Firestore. Serves api.voxpop.audio.
├── core-api/           tier 1 — [RETIRED/Slated for F7] legacy core-api.
├── telephony/          tier 2 — Hono. Phone door: Twilio webhooks, CNAM, SMS,
│                              call-forwarding setup.
├── embed/              tier 3 — Vite SPA. Embed capture widget served at embed.voxpop.audio.
├── web/                tier 3 — Next.js. Inbox/dashboard only (inbox.voxpop.audio).
├── public/             tier 3 — Next.js. Capture surface (prompts.voxpop.audio): public
│                              profiles, prompt views, RSS, oEmbed.
└── mobile/             tier 3 — Expo. Mobile views + mobile-door.

(future apps/ entries, as they emerge)
└── billing/            tier 2 — Stripe + subscriptions, when monetization goes live.

functions/              tier 2 — Cloud Functions. ASYNC, event-driven enrichers.

packages/
├── core/               [RETIRED] legacy shared library for core-api.
├── shared/             Shared types + Zod schemas (records, views) used across all tiers (scope: @vox-pop/shared).
└── hosted/             Shared library for tier-2/BFF services (scope: @vox-pop/hosted).
```

### Why each tier-2 deployable is its own `apps/*` entry, not subdirectories of one `apps/hosted/`

Telephony specifically:
- **External dependency** — Twilio is a real backend dependency with its own credentials and webhook signature verification.
- **Latency budget** — sub-second TwiML responses; can't share a pool with batch enrichment.
- **Bursty load** — a viral prompt could mean thousands of concurrent calls; needs independent autoscaling.
- **Security boundary** — webhook handlers are public endpoints; scoped credentials limit blast radius.
- **Deployment cadence** — telephony hotfixes shouldn't coordinate with BFF deploys.

Same logic applies to future tier-2 services. The pattern: one coherent deployable per `apps/*`, mirroring how `apps/core-api/`, `apps/web/`, `apps/mobile/` are organized today.

### functions/ vs apps/<tier-2-service>/

| | functions/ | apps/<tier-2-service>/ |
|---|---|---|
| Trigger | Firestore event, pub/sub, scheduled | HTTP request (webhook, REST call) |
| Latency | Async; minutes to seconds OK | Synchronous; sub-second for real-time doors |
| Examples | Transcription pipeline, AI tagging, social-video generation | Twilio webhook, identity merge requests, billing webhooks |

Both are tier 2. They differ in runtime, not in tier.

---

## 6. Placement & Route Heuristics

When deciding where a new endpoint or service belongs, ask in order:

1. **Is it a canonical record write** (creating/updating prompts, replies, public profile fields)? → core-api (tier 1).
2. **Is it channel-specific input that produces a canonical record write** (Twilio webhook, embed-widget submission, mobile recorder)? → a *door* (tier 2 if real backend, tier 3 if mostly frontend).
3. **Is it derived/computed state over canonical records** (transcription, AI tags, search indices, CRM notes, identity merges, billing state)? → an *enrichment* (tier 2, async via functions/ OR synchronous via apps/<service>/).
4. **Is it a read/render surface** for the creator or audience? → a *client* (tier 3, usually apps/web or apps/mobile).

### Quick reference

| Concern | Tier | Location |
|---|---|---|
| Post records, public profiles | 1 | `api.antiphony.dev` |
| Handle resolution, identity primitives | 1 | `api.antiphony.dev` |
| Visibility rules | 1 | `api.antiphony.dev` |
| Twilio webhooks (IVR phone door) | 2 | `apps/telephony` |
| Embed widget door | 3 | `apps/embed` (widget served at `embed.voxpop.audio`) |
| Transcription, denoising, AI tags | 2 (async) | `functions/` or Antiphony platform |
| CRM notes/tags, identity-merge state | 2 | `apps/vox-pop-api` (BFF), served from `enrichments/people/items` |
| Contact-sync, phone-replier mapping | 2 | `apps/vox-pop-api` (BFF) — future (Phase-2) |
| Push token registration | 2 | `apps/vox-pop-api` (BFF) |
| Billing / subscription state | 2 | `apps/billing/` (future) |
| Dashboard (creator) UI | 3 | `apps/web` (served at `inbox.voxpop.audio` via the BFF) |
| Public profile / prompt pages (audience) | 3 | `apps/public` (served at `prompts.voxpop.audio` via the BFF) |
| Mobile UI + mobile door | 3 | `apps/mobile` (via the BFF) |
| Web recording UI (web door) | 3 | `apps/web` or `apps/public` |

### Route shape: derived data gets its own route

Once a concern's tier is settled, the second question is what shape its endpoint
takes. Two rules, both learned the same way — by nearly breaking them:

**1. Never widen a record-shaped response with derived fields.** If an
endpoint's payload is typed as a schema from `packages/shared/types/records.ts`,
that payload is a *record*. Computed, presentational, or client-convenience data
does not belong inside it, even when folding it in would save a round trip. Give
the derived thing its own route.

The worked case: `GET /users/me/call-forwarding` on `apps/telephony` returns a
`CallForwardingConfig`. The carrier dial codes a user needs are derivable from
two fields on it (`carrier`, `voxpopNumber`) via a static table, and originally
only ever came back from the setup POST — so a returning user had no way to see
them again. The cheap fix was another key on that response. The right fix was
`GET /users/me/call-forwarding/instructions`, because:

- a record response that grows view fields is the § 3 record/enrichment split
  eroding one convenient field at a time, and it erodes silently — nothing fails,
  the type just stops meaning what it says;
- the existing endpoint's contract stays untouched, so no other consumer has to
  change;
- the extra request is avoidable where it matters. The response that already
  carried the value seeds the client cache (React Query `setQueryData`), so the
  round trip only happens for a client that genuinely lacks it.

**2. Read-only routes take bearer-only auth.** On a tier-2 service, reach for the
uid-resolving middleware (`requireVerifiedUser()` on telephony) *only* on
handlers that write. It exists because a write with a client-supplied uid can be
pointed at another account, so the uid must come from the BFF's view of the
bearer — and paying for that resolution is a BFF round trip per request.

The test is not "does this mutate" but **"does this handler need to name a
uid?"** A read scoped implicitly by the caller's bearer (`{ mode: 'user',
bearer }`) needs no uid and so needs no resolution. A read that takes an
`ownerId` — anything system-auth, anything acting on behalf of someone — still
needs the resolved uid even though it writes nothing.

---

## 7. AT Proto Boundaries

**Replies are NOT published to the AT Proto firehose.** Only prompts are (Phase 4c, [`archive/4c-atproto-prompts.md`](archive/4c-atproto-prompts.md)).

Reasons:
- Reply audio is heavyweight; AT Proto isn't optimized for large blob distribution.
- Reply content is the creator's commercial value; broadcasting it to anyone subscribed to the firehose erodes the product.
- Some replies are private (per visibility rules); they can never go on a public firehose.

### Publishing vs Events — name them differently

| | Publishing | Events |
|---|---|---|
| What | Full content distribution to AT Proto subscribers via public firehose | Lightweight signals ("new reply on prompt X", "reply count = 12") |
| Audience | Anyone subscribed to the firehose, including third-party clients | Internal — tier-2 enrichers, tier-3 clients knowing when to refresh |
| Replies | ❌ Don't publish | ✅ Emit events |
| Prompts | ✅ Publish (Phase 4c) | ✅ Also emit events |

Events fire on any canonical write in tier 1 and fan out to:
- Tier-2 enrichers (start transcription)
- Push-notification service (alert the creator)
- Tier-3 clients via subscription (refresh the dashboard)

This is the internal nervous system. It's NOT the AT Proto firehose. Third parties don't see it.

---

## 8. Identity & Merging

Every door produces a different identity proof. The system has to either treat them as separate persons forever, or have a way to say "this phone caller is the same person as this AT Proto user."

### The matrix

| Pattern | Mechanism | Pro | Con |
|---|---|---|---|
| **Auto-merge on signup** | New web user provides phone at signup → silent merge | Zero friction | Retroactive privacy leak — creator sees Sarah's anonymous calls were Sarah |
| **Manual link** | User does explicit phone-ownership verification flow | Clean consent | Users won't bother; identities stay fragmented |
| **Creator-mediated soft link** | Dashboard surfaces "likely same person, combine?" suggestions | Creator does the work, plausible-consent story | Less automated, requires UX |

### Recommended approach

**Manual link as the system-of-record + creator-mediated suggestions as a UX layer.**

- System-level merges happen ONLY when the replier proves ownership of their phone number (or other identity proof their door used) via a verification step. This is consent-driven on the replier's side.
- Dashboard CRM may *suggest* merges to the creator ("this anonymous caller might be @sarah.bsky.social — combine in your CRM?"). Creator-side combinations are a CRM-only concept; they don't propagate to tier 1.

### Where it lives

The **BFF (`apps/vox-pop-api`)**, under `/api/v1/people/*`, backed by
`enrichments/people/items/{viewerUid}_{targetUid}`. Owns:
- CRM notes/tags per (creator, person) — **shipped**.
- Merge / linkage state (`aliases` set on the enrichment record) — **shipped** (the creator-mediated manual link above; system-level consent-driven merges are future).
- Phone-number ↔ person mappings — future (Phase-2 contact-sync).
- Person-level aggregates — derived at read time by tier-3 clients.

> **History.** This began as its own tier-2 deployable, `apps/relationships/`.
> It was never deployed, and the dashboard's `NEXT_PUBLIC_RELATIONSHIPS_BASE_URL`
> was configured nowhere — so the People tab's notes/tags calls fell through to
> the same-origin dev fallback and 404'd silently. Rather than stand up a fifth
> origin for four routes, the service was folded into the BFF (2026-07-25); the
> storage layout is unchanged. The extraction heuristics in § 5 still hold — CRM
> simply doesn't meet them: no external dependency, no independent latency
> budget, no separate scaling profile, and it shares the `/api/v1/people`
> surface with the audience list it annotates.

### Gnarly bits

- **Retroactive vs prospective merge.** When the merge happens, previous anonymous replies retroactively show as "from Sarah." This is meaningful (otherwise the merge is empty), but the creator dashboard should *surface* the merge as a transparent affordance ("Sarah linked her phone — these 3 previous replies are now attributed to her account"). No silent rewrites.
- **AT Proto publishing.** Identity linkage proofs stay in tier 2 — they're never published to the AT Proto firehose. The resulting Reply attribution in tier 1 is canonical; Sarah's atproto record (when she publishes one) just says "@sarah authored these replies." Nobody outside the system knows she was once "anonymous +1-555-1234."
- **Reverse direction (account deletion).** See §9.

---

## 9. GDPR / Deletion

**User owns their replies.** When an authenticated replier deletes their account, their replies disappear.

| Case | Default |
|---|---|
| **Authenticated replier** (web/mobile/API/atproto-linked) | Cascade-delete: account deletion removes all replies authored by that user. Tier-1 cascade triggers tier-2 cleanup via the deletion-event firehose. |
| **Anonymous replier** (phone caller who never signed up, embed visitor) | Two paths: <br>**(a)** Explicit deletion via verified identity proof (SMS code to the phone number, or the embed-widget's session token) — the tier-2 verification service issues a verified-deletion-request, tier 1 honors it. <br>**(b)** Auto-purge after a retention window (TBD; 90 days or a year, set by privacy policy). |
| **Merge case** (anonymous → authenticated) | Anonymous record collapses into authenticated record at merge time. The user can then delete normally. |

### Creator-side affordance

When a replier deletes, the creator shouldn't see content silently vanish. Tombstone affordance: *"[Reply deleted by replier]"* preserves history (a reply existed at this timestamp) without retaining the content. Same pattern Slack/Discord use.

### Where the deletion logic lives

- Tier 1 owns the actual records, so the cascade delete is a tier-1 endpoint.
- The identity verification step before deletion (SMS code, phone proof) is door-specific and lives in the tier-2 service that owns that channel (apps/telephony for phone, apps/web for embed). Tier 2 issues a verified-deletion-request → tier 1 honors it.

---

## 10. Relationship to Service-Shim Retirement

The former `drafts/apps-web-service-shim-retirement.md` draft (now deleted; preserved in git history) was superseded by this spec. Its goal — *"apps/web becomes a pure HTTP client of core-api"* — is wrong under this model:

- apps/web is a tier-3 client AND embeds a tier-3-physical/tier-2-logical web door. It legitimately has frontend orchestration that's neither tier-2 backend code nor pure HTTP-pass-through.
- The IVR services in `apps/web/src/services/ivr/` aren't shims to retire — they're tier-2 telephony code in the wrong directory. The right move is to **relocate** them to `apps/telephony/`, not delete them.
- `server-proxy-inprocess.ts` and `apps/web/src/services/*` continue to exist as the orchestration layer that fans out tier-1 + tier-2 reads. They get HTTP-ified internally (read tier 1 over HTTP, read tier-2-owned collections over HTTP or Firestore), but the orchestration *itself* is legitimate.

## 11. Per-Feature Classification

Re-applying the heuristics from §6 to existing endpoints. Status as of the Antiphony & BFF integration (Stream 4):

| Feature | Today | Target | Notes |
|---|---|---|---|
| `/api/v1/posts` | BFF / Antiphony | ✅ correct | Single post collection in `api.antiphony.dev`; reply-presence discriminates. |
| `/api/v1/people/*` | BFF / relationships | ✅ correct | Base list and CRM tags/notes served via BFF (`apps/vox-pop-api`) with storage in `enrichments/people/items`. |
| `/api/v1/organizations/*` | BFF | ✅ correct | Member and invite management served via the BFF. |
| `/api/v1/users/me/call-forwarding/*` | `apps/telephony` | ✅ correct | Forwarding data/rules served by the telephony service. |
| `/api/v1/notifications/*` | BFF | ✅ correct | Handled in the BFF. |
| `/api/v1/auth/session` | BFF | ✅ correct | Auth session cookie minted by the BFF at `api.voxpop.audio`. |
| `/oembed`, RSS feeds | BFF / public | ✅ correct | Served by the public capture frontend reading from the BFF. |

### Active migration candidates

*All structural decoupling is complete.* The current active stream is **Stream 4 (Forward Plan)**: nuking legacy Firestore prompts/replies and transitioning all frontend surfaces (`apps/web`, `apps/public`) to read/write exclusively through the new Hono BFF (`apps/vox-pop-api`) calling `api.antiphony.dev`.

---

## 12. Migration Playbook

> [!NOTE]
> **Update (2026-06-27):** With the graduation of the open core to the standalone `bbthorson/antiphony` repo and the introduction of the Hono BFF (`apps/vox-pop-api`), the playbook below is historical. New features are built either directly in the BFF (for app-specific logic/compositions) or in the standalone `bbthorson/antiphony` repo (for core audio/post primitives).

Converting an existing apps/web-only feature into a hybrid (Historical reference):
1. **Define the primitive.** Strip per-viewer fields, hosted-tier fields, derived state. Zod schema in `packages/shared/types/`.
2. **Add the endpoint** on the BFF or Antiphony PDS.
3. **Move enrichment state** into local `enrichments/` collection.
4. **Update client-side fetches** to hit the BFF.

---

## 13. Open Questions

- **BFF Orchestration Latency.** Compiling views by fetching post records from Antiphony over HTTP and merging with local Firestore enrichments. Needs profiling as load increases.
- **Audio Bucket Signing.** Pointing all clients to CDN/Storage signed URLs generated by Antiphony and returned through the BFF.

---

## 14. Decision Log

- **2026-05-14** — Drafted in response to the production dashboard outage (hotfix #384).
- **2026-06-27** — Updated to reflect the graduation of open core to standalone `bbthorson/antiphony` and the introduction of Hono BFF (`apps/vox-pop-api`) on Cloud Run. Prompts and replies unified under `dev.antiphony.audio.post`. All client routing moves through the BFF.
- **2026-08-08** — Added § 6 *Route shape*, recording the two endpoint-shape rules the `apps/mobile` call-routing screen forced a decision on: derived data gets its own route rather than widening a record-shaped response, and read-only routes take bearer-only auth.
- Supersedes the former `drafts/apps-web-service-shim-retirement.md` (deleted; in git history). The retirement draft's "pure-HTTP apps/web" target is wrong under the new model.
