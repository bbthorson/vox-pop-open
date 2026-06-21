# Data Separation: A Three-Tier Hub-and-Spoke Architecture

> **Status:** Draft, under review. Codifies the architectural model for *what goes where* in the Vox Pop codebase. Companion to [`architecture.md`](architecture.md) (server-side topology) and [`decoupling-migration.md`](decoupling-migration.md) (the migration that got us here).
> **Owner:** Brad.
> **Supersedes:** the former `drafts/apps-web-service-shim-retirement.md` draft (since deleted; in git history) — its "pure-HTTP apps/web" target is wrong, see §10.

---

## 1. Principle

**The system is a hub-and-spoke: core-api is the canonical record store at the hub. Doors are channel-specific producers. Enrichments are derived-data producers. Clients are readers. Open-source is the hub; the spokes are hosted / commercial.**

Three tiers, each with a clear role:

| Tier | What it owns | Open-source? |
|---|---|---|
| **Tier 1 — core-api** | Canonical records: prompts, replies, public profiles. Identity primitives. Visibility rules. The minimum surface required for an open-source Vox Pop instance. | ✅ open |
| **Tier 2 — hosted services** | (a) **Doors** — channel-specific adapters that translate inbound input into canonical core-api writes. (b) **Enrichments** — derived/computed data over canonical records (transcription, denoising, AI tags, CRM notes, identity-merge state). | ❌ commercial |
| **Tier 3 — clients** | UI surfaces that read tier 1 + tier 2 and render views: the web dashboard, public pages, mobile app, embed widget, future third-party AT Proto clients. Each client may also embed a *door* for content creation. | mixed |

Replaces the earlier "primitive + apps/web enrichment" two-tier framing, which conflated *doors* (input adapters) with *enrichments* (derived processors) and put both in apps/web.

---

## 2. The Doors Abstraction

A **door** is anything that converts channel-specific input into a canonical core-api write. The reply-creation pathway is intentionally omni-channel — multiple doors funnel into the same hub.

Today and near-term:

| Door | Channel | Identity proof | Physical location |
|---|---|---|---|
| **Web** | Browser records audio | Session cookie / AT Proto OAuth (dashboard); responder SMS/OTP (public) | Split: creator dashboard recording UI in apps/web; public audience recording UI in apps/public. Both POST to core-api's audio upload endpoint. |
| **Embed** | Browser on a third-party website embeds a recorder | Anonymous / guest / per-prompt token | apps/embed (Vite SPA at `embed.voxpop.phonicfactory.com`); apps/web `?mode=embed` retained for backcompat |
| **Phone (IVR)** | Caller dials a Twilio number, leaves a voicemail | Phone number + optional CNAM | apps/telephony (Hono service; PR-E3 + PR-E4 shipped) |
| **Mobile** | Mobile app user records audio | Session cookie / AT Proto OAuth | apps/mobile |
| **API** (future) | Programmatic POST | Bearer token | core-api itself, or an api-gateway door |

### Why the abstraction matters

1. **Heterogeneous identity proofs converge on one record contract.** Every door has its own way to identify the replier (session, phone, anonymous-with-attribution, bearer token). core-api's `POST /api/v1/replies` accepts a normalized "this is who claimed to leave this reply" envelope, regardless of door. Each door owns its own identity-proof step.

2. **Logical doors don't always need a physical service.** The web door is mostly frontend code + a core-api endpoint — no middleware layer. The phone door is a real backend service because Twilio is a real backend protocol. Don't reify every door into its own deployable; only when channel infrastructure demands it.

3. **Doors are an extension point.** Adding a Discord bot, a kiosk integration, an SMS-only reply path = "write a new door that produces canonical Reply records." Open-source story: self-hosters can run whichever doors they want; the canonical store is the same.

---

## 3. The Enrichments Pattern

An **enrichment** is anything that computes derived state from canonical records — transcription, denoising, AI tags, CRM notes, identity-merge state, search indices, social-video generation. Enrichments are always *post-record*, never *pre-record*.

### Async/event-driven by default

Enrichments fire from a Firestore-trigger or pub/sub event when a new record lands in core-api. They never block a door's response to the caller/replier. The door's job ends when the canonical record is written; enrichers pick up from there.

```
Door (e.g., phone) → core-api: POST /api/v1/replies → 200 to door
                              ↓ (Firestore write triggers fire)
                              ├─ enrichment/audio (transcription, denoising)
                              ├─ enrichment/ai (tags, summaries)
                              └─ search-indexing
```

This is the AT Proto PDS → AppView pattern: write canonical record, broadcast event, derive state asynchronously.

### Storage: namespaced collections in the same Firestore

Derived data lives in a sibling collection namespace, NOT in canonical record fields. core-api's `replies/{id}` document contains only canonical fields. The enrichments namespace contains transcripts, AI tags, denoised-audio URLs, per-author CRM notes, etc.

```
Firestore (project: vox-pop-simple)
├── prompts/                                     ← canonical (tier 1 writes)
├── replies/                                     ← canonical (tier 1 writes)
├── users/                                       ← canonical (tier 1 writes)
└── enrichments/
    ├── replies/items/{replyId}                  ← derived (tier 2 writes)
    └── people/items/{viewerUid}_{targetUid}     ← derived (apps/relationships writes: CRM notes/tags + merge aliases)
```

**On the `items/` segment:** Firestore paths strictly alternate `collection/doc/collection/doc/...`. The `enrichments/` prefix is a logical namespace; under it we need a doc-level partition (`replies`, `people`, …) and then an `items` sub-collection to hold the actual records. `enrichments/replies/{id}` (3 segments) isn't a valid Firestore path because `replies` would need to be a doc, not a collection. The `items/` segment is the necessary collection slot so the path resolves as `enrichments` (collection) → `replies` (doc) → `items` (collection) → `{id}` (doc).

**Why this and not a separate Firestore database:**

- **Schema purity** — core-api's documents have only canonical fields. Self-hosters running just core-api see clean records with no phantom null fields like `transcript: null`.
- **One Firestore, one project, one set of credentials.** No multi-database juggling, no second backup pipeline.
- **Security rules** scope `/enrichments/**` to a hosted-service-account claim; core-api's service account is denied write access to the namespace. One rules file, two namespaces.
- **Cascade-on-delete via Cloud Function trigger** — when `replies/{id}` is deleted in core-api, a trigger in `functions/` deletes `enrichments/replies/items/{id}`. No cross-project coordination.
- **Easy graduation path for self-hosters** — drop the `enrichments/` namespace and you have a clean Firestore. Fork-and-modify is straightforward.

**Versus the write-back model** (hosted writes derived fields back onto canonical records via core-api's REST API): rejected. Self-hosters end up with a schema full of paid-tier-only fields. The namespace approach gives the same operational simplicity without that cost.

### Read path

Tier-3 clients (web dashboard, mobile app) compose views by reading from both namespaces. Today this happens in apps/web's service layer via `serverProxy`. Long-term it could move to a tier-2 *view service* if the orchestration grows complex, but a service-layer fanout-and-merge is fine for now.

---

## 4. Clients (Tier 3)

Clients are read-side surfaces that render views. Each client may also embed a *door* — these are different roles, and it's worth being explicit:

| Client | Role: client | Role: door |
|---|---|---|
| apps/web dashboard | Renders creator's data (prompts, replies, people) | Web door: creator's audio-recording UI |
| apps/public | Renders public profile pages, public prompt pages (audience-facing) | Web door: public audience recording UI |
| apps/mobile | Renders feed, prompt detail, people list | Mobile door: mobile audio recorder |
| apps/embed/ (shipped PR #450) | n/a (it's a door, not a viewer) | Embed door: iframe loaded by third-party sites |
| Future third-party AT Proto clients | Read core-api directly | (depends on the client) |

**Clients only read from tier 1 + tier 2.** They never write directly to Firestore. Writes go through core-api's REST API (for canonical) or hosted service REST APIs (for tier-2-owned state like CRM notes).

**Public pages and the dashboard are now separate Next.js apps** — the public capture surface was extracted into `apps/public` (the apps/public split, `apps-public-split.md`), leaving `apps/web` as the inbox/dashboard only. Splitting isolates their runtime dependencies and keeps the public app Firebase-admin-free (shared UI/data/auth seams live in `@vox-pop/ui`, `@vox-pop/web-api`, `@vox-pop/web-auth`).

**Embed widget stays in apps/web for now**, graduates to `apps/embed/` when it goes to production (different production characteristics: aggressive CDN caching, versioned URLs, tiny bundle, no React).

---

## 5. Directory Layout

```
apps/
├── core-api/           tier 1 — Hono, open-source. Canonical record store + identity.
├── telephony/          tier 2 — Hono. Phone door: Twilio webhooks, CNAM, SMS,
│                              call-forwarding setup. First concrete tier-2 backend.
│                              Scaffold + business logic landed in PR-E2 / E3 / E4
│                              (per decoupling-migration.md).
├── identity/           tier 2 — Hono. People-enrichment service: per-viewer CRM
│                              notes/tags + identity-merge at
│                              enrichments/people/items/{viewerUid}_{targetUid}.
│                              Verifies bearers locally (firebase-admin); domain
│                              logic in packages/hosted. See
│                              specs/people-enrichment-split.md.
├── embed/              tier 3 — Vite SPA, the chrome-less iframe. Carved out
│                              of apps/web `?mode=embed` in PR #450; deploys to
│                              Firebase Hosting at `embed.voxpop.phonicfactory.com`.
├── web/                tier 3 — Next.js. Inbox/dashboard only + creator web-door
│                              (recording UI). Public pages extracted to apps/public.
├── public/             tier 3 — Next.js (standalone, backend `vox-pop-prompts` @
│                              prompts.voxpop…). Anonymous capture surface: public
│                              profiles, prompt views, RSS, oEmbed + responder
│                              SMS/OTP web-door. See specs/apps-public-split.md.
└── mobile/             tier 3 — Expo. Mobile views + mobile-door.

(future apps/ entries, as they emerge)
└── billing/            tier 2 — Stripe + subscriptions, when monetization goes live.

functions/              tier 2 — Cloud Functions. ASYNC, event-driven enrichers
                              (transcription, denoising, AI tags, scoring, social video).
                              HTTP-style synchronous work goes to apps/<service>/ instead.

packages/
├── core/               Shared library for tier 1 (service classes, schemas).
├── shared/             Shared types + Zod schemas (records, views) used across all tiers.
└── hosted/             Shared library for tier-2 services (NOT a deployment target).
```

### Why each tier-2 deployable is its own `apps/*` entry, not subdirectories of one `apps/hosted/`

Telephony specifically:
- **External dependency** — Twilio is a real backend dependency with its own credentials and webhook signature verification.
- **Latency budget** — sub-second TwiML responses; can't share a pool with batch enrichment.
- **Bursty load** — a viral prompt could mean thousands of concurrent calls; needs independent autoscaling.
- **Security boundary** — webhook handlers are public endpoints; scoped credentials limit blast radius.
- **Deployment cadence** — telephony hotfixes shouldn't coordinate with relationships-service deploys.

Same logic applies to future tier-2 services. The pattern: one coherent deployable per `apps/*`, mirroring how `apps/core-api/`, `apps/web/`, `apps/mobile/` are organized today.

### functions/ vs apps/<tier-2-service>/

| | functions/ | apps/<tier-2-service>/ |
|---|---|---|
| Trigger | Firestore event, pub/sub, scheduled | HTTP request (webhook, REST call) |
| Latency | Async; minutes to seconds OK | Synchronous; sub-second for real-time doors |
| Examples | Transcription pipeline, AI tagging, social-video generation | Twilio webhook, identity merge requests, billing webhooks |

Both are tier 2. They differ in runtime, not in tier.

---

## 6. Placement Heuristics

When deciding where a new endpoint or service belongs, ask in order:

1. **Is it a canonical record write** (creating/updating prompts, replies, public profile fields)? → core-api (tier 1).
2. **Is it channel-specific input that produces a canonical record write** (Twilio webhook, embed-widget submission, mobile recorder)? → a *door* (tier 2 if real backend, tier 3 if mostly frontend).
3. **Is it derived/computed state over canonical records** (transcription, AI tags, search indices, CRM notes, identity merges, billing state)? → an *enrichment* (tier 2, async via functions/ OR synchronous via apps/<service>/).
4. **Is it a read/render surface** for the creator or audience? → a *client* (tier 3, usually apps/web or apps/mobile).

### Quick reference

| Concern | Tier | Location |
|---|---|---|
| Prompt records, reply records, public profiles | 1 | apps/core-api |
| Handle resolution, AT Proto OAuth, identity primitives | 1 | apps/core-api |
| Visibility rules | 1 | apps/core-api |
| Twilio webhooks (IVR phone door) | 2 | apps/telephony (shipped PR-E3/E4) |
| Embed widget door | 2 (logical) / 3 (physical) | apps/embed (shipped PR #450); apps/web `?mode=embed` retained for backcompat |
| Transcription, denoising, AI tags | 2 (async) | functions/ |
| CRM notes/tags, identity-merge state | 2 | apps/relationships (shipped — notes + merge); served from enrichments/people/items |
| Contact-sync, phone-replier mapping | 2 | apps/relationships (future — Phase-2 consumer-call-app) |
| Push token registration | 2 | apps/web today (small surface) |
| Billing / subscription state | 2 | apps/billing/ (future) |
| Dashboard (creator) UI | 3 | apps/web `/(dashboard)/*` |
| Public profile / prompt pages (audience) | 3 | apps/public |
| Mobile UI + mobile door | 3 | apps/mobile |
| Web recording UI (web door) | 3 (physical) / 2 (logical) | apps/web |

---

## 7. AT Proto Boundaries

**Replies are NOT published to the AT Proto firehose.** Only prompts are (Phase 4c, [`4c-atproto-prompts.md`](4c-atproto-prompts.md)).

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

The *relationships service* in tier 2 — **`apps/relationships/` (shipped)**. Owns:
- CRM notes/tags per (creator, person) — **shipped**.
- Merge / linkage state (`aliases` set on the enrichment record) — **shipped** (the creator-mediated manual link above; system-level consent-driven merges are future).
- Phone-number ↔ person mappings — future (Phase-2 contact-sync).
- Person-level aggregates — derived at read time by tier-3 clients.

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

The retirement draft's effort estimate also no longer applies — the work is *relocation*, not deletion, and the size depends on the IVR refactor's design.

Action: leave the retirement draft in place for now as a historical artifact; mark its status as superseded.

---

## 11. Per-Feature Classification

Re-applying the heuristics from §6 to existing endpoints. Status as of 2026-05-21 (refreshed alongside the envelope-Phase-5 doc-rot sweep):

| Feature | Today | Target | Notes |
|---|---|---|---|
| `/api/v1/prompts/*` | core-api | ✅ correct | Canonical |
| `/api/v1/replies/*` | core-api (notes split landed PR #403) | ✅ correct | Reply notes live in `enrichments/replies/items/{id}` per the namespace pattern; apps/web reply-detail hydration fetches both and merges. Canonical worked example for the pattern. |
| `/api/v1/people/*` | core-api (ported PR-F2 + PR-F3a) | hybrid | Base list now in core-api; per-viewer CRM notes/tags also on core-api today. Phone/CRM-merge enrichment to a future tier-2 relationships service remains future work. |
| `/api/v1/organizations/*` | core-api (ported PR-A) | core-api | Originally framed as `apps/web` (membership management is hosted-tier), but reversed: all org endpoints were ported to core-api as `core-only`. Membership-as-its-own-service is no longer planned. |
| `/api/v1/users/me/call-forwarding/*` | core-api (data layer, PR-E1) + apps/telephony (user-facing, PR-E4) | ✅ correct | Data API on core-api; user-facing GET/POST/DELETE/verify on telephony. Dashboard + mobile hit telephony directly. |
| `/api/v1/users/me/phone-lookup` | apps/telephony (PR-E4) | ✅ correct | Twilio Lookup v2 passthrough. |
| `/webhooks/sip/*` | apps/telephony (PR-E4) | ✅ correct | Root-mounted on telephony, NOT under `/api/v1`. Twilio webhook URLs re-pointed in the console. |
| `/api/v1/notifications/*` (FCM tokens) | core-api (ported PR-F3a) | core-api | Originally framed as `apps/web` (tiny surface, doesn't warrant own service), but reversed: ported to core-api as `core-only`. |
| `/api/v1/atproto/*` | apps/web | apps/web (session-cookie-coupled) | Auth flow lives with the cookie. Reclassified `web-only-deferred` 2026-04-26 — not by-design-permanent; eventual move to core-api per `4c-atproto-prompts.md` lines. |
| `/api/v1/auth/session` | apps/web | apps/web (per-origin cookie) | Per [`auth-architecture.md`](auth-architecture.md) |
| `/api/v1/webhooks/twilio/*` (any non-SIP) | n/a | apps/telephony | When/if more webhooks appear |
| `/oembed`, RSS feeds | apps/web | apps/web (tier-3 read path) | They read tier 1; no enrichment fetch needed for these |

### Active migration candidates

In rough priority order:

1. ~~**Reply notes split**~~ — **Done** (PR #403). Canonical worked example for the namespace pattern, captured in the `split-to-enrichments` skill.
2. ~~**People enrichment split**~~ — **Done** (PR #574). The full design pass in [people-enrichment-split.md](people-enrichment-split.md) chose `personId = ${viewerUid}_${targetUid}` (Option D), kept phone sourced from Firebase Auth (no cache), and shipped the `PersonEnrichmentRecord` (notes/tags/aliases) inside the `apps/relationships/` deployable rather than core-api. See that doc's §9 for the in-flight mobile-redesign extensions (lifecycle/score/cadence fields + opt-in discovery directory).
3. **AI enrichments to namespace** — transcription, summaries, sentiment, voice-isolation output, social-video output etc. currently live in `replies/{id}` canonical record alongside structural fields. Should move to `enrichments/replies/items/{id}` to keep the canonical record minimal. Async writes via `functions/` triggers stay where they are; this is a Firestore field-relocation, not a runtime change. **The migration plan is staged across four PRs** to manage rollback risk — see [ai-enrichment-split.md](archive/ai-enrichment-split.md) for the field-by-field decisions (15 fields move, `waveformPeaks` + `audioDurationSec` intentionally stay canonical), the public-view-strip rules, and the per-stage scope estimates.
4. ~~**`apps/relationships/` deployable**~~ — **Done** (PR #574). Tier-2 service carrying per-viewer CRM notes/tags + identity-merge at `enrichments/people/items/{viewerUid}_{targetUid}`; domain logic in `packages/hosted`. See [people-enrichment-split.md](people-enrichment-split.md).

---

## 12. Migration Playbook

Converting an existing apps/web-only feature into a hybrid:

1. **Define the primitive.** What's the minimal shape any open-core consumer would want? Strip per-viewer fields, hosted-tier fields, derived state. Zod schema in `packages/shared/types/`.
2. **Add the core-api endpoint** for the primitive. Route handler, service binding in `core-services-firebase.ts`, tests.
3. **Move enrichment state into `enrichments/<resource>/{id}`** Firestore namespace. Update Firestore security rules to scope writes.
4. **Update apps/web's tier-3 service layer** to: (a) HTTP fetch primitive from core-api, (b) Firestore-read or HTTP-fetch enrichment, (c) merge before returning to UI.
5. **Don't touch `server-proxy-http.ts`** for hybrid methods. Hybrid methods are not pure pass-throughs; they stay routed through `inprocessImpl` because the orchestration lives in apps/web.
6. **Update the dispatcher (`server-proxy.ts`).** If the method was previously in `httpImpl`, remove it (pattern matches hotfix #384). Mobile gets core-api directly for the primitive.

Worked example: see the people split outline in §11 candidate #2.

---

## 13. Open Questions

- **Read-path latency.** Two Firestore reads per record (canonical + enrichments) means ~2× the per-record read cost. Probably fine in practice (Firestore parallel reads are cheap), but worth measuring on real data once we have it.
- ~~**Where does identity-merge logic live initially?**~~ **Resolved** — it earned its own deployable, `apps/relationships/` (PR #574), with domain logic in `packages/hosted`. (Originally expected to sit in apps/web until phone/email/atproto/CRM-merge surfaces accumulated; the mobile-redesign CRM + contact-sync work was the surface that tipped it.)
- **Embed widget physical home.** Stays in apps/web (test homepage today). When does it graduate to apps/embed/? Trigger: real third-party site embeds → versioning + caching matter → carve out.
- **API door (programmatic POST).** Do we expose `POST /api/v1/replies` directly on core-api (with a bearer token) and call that "the API door," or build a separate apps/api-gateway/? Probably the former — core-api's REST surface already accepts programmatic calls.
- **Backpressure on partial enrichment failure.** If core-api primitive fetch succeeds but enrichment read fails, serve partial-with-null enrichment or 500? Probably partial-with-null for resilience; needs a per-feature call.

---

## 14. Decision Log

- **2026-05-14** — Drafted in response to the production dashboard outage (hotfix #384), which exposed that PR #380's "X is apps/web-only" framing was too blunt. Initial draft used a two-tier "primitive + enrichment" model.
- **2026-05-14** — Rewrote end-to-end with the three-tier doors/enrichments/clients model after architectural discussion. Decisions:
  - **Three tiers, not two.** Doors and enrichments are different kinds of tier-2 thing.
  - **Namespaced Firestore collections** for derived data (`enrichments/`), not write-back to canonical records. Reverses earlier `packages/hosted/README.md` framing.
  - **One `apps/*` deployable per coherent tier-2 service** (apps/telephony as first concrete one), not a monolithic apps/hosted/.
  - **Replies don't publish to AT Proto firehose**; events do, publishing doesn't.
  - **Manual link for identity merging**, with creator-mediated CRM suggestions as a UX layer.
  - **Authenticated repliers cascade-delete; anonymous repliers via verified deletion or retention window.**
- Supersedes the former `drafts/apps-web-service-shim-retirement.md` (deleted; in git history). The retirement draft's "pure-HTTP apps/web" target is wrong under the new model.
