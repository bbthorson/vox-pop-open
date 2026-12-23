---
status: active
last_validated: 2026-12-23
---

# Spec: Prompt reach — views, listens, and a real performance panel

> **Status: phase 1 EXECUTED 2026-09-06.** Views ship: the counters, the public
> beacon, the composed reads and the panel's reach section. Phases 2–4 (listens,
> Analytics Engine trend, unfurls) are still design — see § 13 for what each
> still needs and § 13.2 for exactly what landed.
>
> **Revalidated 2026-12-23 against the tree** (previously 2026-11-05; nothing
> about reach has moved between the two). Phase 1 is as § 13.2 describes.
> Phases 2–4 have not started: no client sends `kind: 'listen'`, there is no
> Analytics Engine binding in `apps/vox-pop-api/wrangler.jsonc`, nothing counts
> OG renders, and `apps/embed` sends no reach beacon of any kind. §§ 1–12 are
> the design as it was written on 2026-09-06, and their line citations are from
> that date. Where the build differs from the design, § 13.2 is right.
>
> **Premise:** the creator's performance surface showed a numerator with no
> denominator, and the schema field that would supply the denominator had
> existed, unwritten, since it was defined. Every claim about the tree was
> verified against it; the verification commands are in § 12.

## 1. The problem

`PromptDetailPanel` tells a creator how many replies a prompt got. It cannot
tell them **how many people saw it**, so it cannot tell them the one thing that
changes what they do next:

| What the creator sees | What they can't tell | The fix it implies |
| :--- | :--- | :--- |
| 12 replies | Was it seen 20 times or 2,000? | — |
| 12 / 20 seen | The prompt landed; distribution is the ceiling | Reshare it |
| 12 / 2,000 seen | Distribution is fine; the prompt is the problem | Rewrite it |

Those two diagnoses have opposite remedies, and today the panel supports
neither. Reply count on its own is a vanity number.

### 1.1 The schema already has the hole

`packages/shared/types/views.ts`, as it was before phase 1 (today the two
fields are `.optional()`, at lines 211–212, for the reason § 13.2 gives):

```ts
analytics: z.object({
    views: z.number().default(0),
    listens: z.number().default(0),
```

**Nothing anywhere writes either field.** This is not a new concept in the data
model; it is an unfinished one.

### 1.2 The whole `analytics` block is dead, not just these two fields

> **Resolved 2026-10-04.** The engagement half now ships too: see
> `docs/tech-debt.md` § The `analytics` rollup. What follows is the state this
> spec was written against.

This is the part worth knowing before scoping. `packages/bff-client/antiphony-view-adapter.ts:137`
composes every prompt read and says:

> *"analytics / moderation / aiSummary / aiLabels / tags left undefined — F4
> enrichment cluster, not merged into the composed reads yet."*

and at line 32:

> *"**F4 cluster** (analytics/sentiment/AI-summary/moderation/CRM notes) is not
> on these reads yet — left `undefined` rather than faked, so those surfaces
> render their empty state until F4 merges the enrichment layer."*

So `avgEngagementScore` and `sentimentBreakdown` are `undefined` on every
prompt read in production too, and the panel's entire aggregate section renders
its empty state for **every account, paid or free**. The per-reply scores are
real (`composed-reply-view.ts:118`); only the per-prompt rollup is missing.

Two consequences:

1. `docs/features/dashboard-prompt-analytics.md` describes a free/paid split
   that no user has yet experienced, because neither half renders.
2. The free-vs-pending distinction that doc is careful about ("No sentiment data
   yet" is *"a lie to a free account"*) is, right now, shown to everyone.

Reach is the half of this with **no upstream dependency** — it needs no
enrichment, no F4, and no Antiphony change. That is the argument for doing it
first rather than waiting for the rollup.

## 2. What we are building

Three numbers on the prompt performance panel, as a funnel:

```
Views  →  Listens  →  Replies       reply rate: 12 / 240 = 5%
 240        88          12
```

- **View** — a human loaded the prompt page (or the embed) and it became visible.
- **Listen** — a human played the prompt's audio past a meaningful threshold (§ 6).
- **Reply** — already have it (`prompt_app_state.reply_count`).

Plus, optionally, **unfurls** (§ 5.4) — how many times the link was previewed by
a social crawler, which is a free proxy for "was this link actually posted
anywhere".

### 2.1 Gate posture: free

`docs/features/dashboard-prompt-analytics.md` set the rule and it decides this
case without a new argument:

> *"counts free for everyone, AI-derived signals ride the enrichment gate"* —
> because gating something with no bill behind it is *"the same argument that
> killed `prompts.live-limit`"*.

Views and listens are counts. There is no per-unit invoice (§ 4 keeps the write
path at one Postgres upsert). **They ship free**, they name no gate, and they
need no `FeatureIdSchema` member.

## 3. Why not Cloudflare Web Analytics

The idea that prompted this was "put Cloudflare Analytics on the public pages."
The instinct is right, the product is wrong.

**Cloudflare Web Analytics** is a dashboard for the *site owner*. To render a
per-creator number from it we would query the account-scoped GraphQL Analytics
API with an account token, filter `rumPageloadEventsAdaptiveGroups` on
`requestPath`, and un-sample the result — per prompt, per dashboard load. That
is a reporting tool being used as a per-tenant metrics store, and it fights the
tool the whole way: account-scoped credentials on a per-tenant read path,
path-string coupling to our URL structure, and no way to record a *listen* at
all, because a listen is not a page load.

**Workers Analytics Engine** is the Cloudflare product built for this shape:
`writeDataPoint({ blobs, doubles, indexes })` from a Worker, read back over the
SQL API, arbitrary cardinality on the index. § 5.3 uses it — for the time series,
which is the part it is genuinely better at than Postgres.

But note what § 4 concludes: **the headline number needs no Cloudflare product
at all.** Worth saying plainly, since the question was framed around one.

## 4. Where the numbers live: two stores, deliberately

| | Store | Grain | Feeds |
| :--- | :--- | :--- | :--- |
| **Lifetime counts** | `prompt_app_state` (Neon) | one row per prompt | `analytics.views` / `analytics.listens` on every prompt read |
| **Trend + dimensions** | Workers Analytics Engine | one event per view/listen | the sparkline and the referrer/country breakdown (phase 2) |

### 4.1 Why Postgres for the headline

`prompt_app_state` already exists and is already the per-prompt counter table
(`migrations/0001_wave1_leaf_adapters.sql:115-122`):

```sql
CREATE TABLE IF NOT EXISTS prompt_app_state (
    post_id        text PRIMARY KEY,
    reply_count    integer     NOT NULL DEFAULT 0,
    last_reply_at  timestamptz,
    status         text        NOT NULL DEFAULT 'live',
    ...
);
```

Same grain, same lifecycle, same read path. `reply_count` is already incremented
by the exact upsert pattern two more counters need
(`adapters/outbound/postgres/prompt-app-state.ts:128-131`). Adding
`view_count` / `listen_count` here means:

- **the read path does not change** — the composed prompt view already selects
  this row, so the headline numbers cost zero extra queries and zero extra
  latency on the dashboard;
- **it works in local dev and in tests** — PGlite and the in-memory fakes get it
  for free, where an AE binding would need a stub;
- **no new secret** — querying AE needs an account-scoped API token the BFF does
  not hold today.

### 4.2 Why Analytics Engine for the rest

Lifetime counters cannot answer "did the reshare on Tuesday do anything" or
"where is this traffic coming from", and maintaining a rolling 30-day window in
Postgres means either a per-day rollup table or a scan. AE is built for exactly
that and is cheap to write to. It earns its place at phase 2, not phase 1.

**AE constraints to design around, not discover later** (verify current numbers
against Cloudflare's docs before implementing — these are version-sensitive):

- It **samples** at volume; counts must be recovered with `SUM(_sample_interval)`,
  not `COUNT(*)`. A raw `COUNT(*)` silently under-reports once traffic grows,
  which is the worst possible failure mode for a number a creator is
  interpreting.
- **Retention is bounded** (~90 days). AE is therefore correct for "last 30
  days" and wrong as the source of truth for a lifetime total — which is
  precisely the split in § 4.
- Writes are fire-and-forget and **cannot be updated or deleted**. A bad write is
  permanent until it ages out.
- One index per data point; index and blob sizes are capped.

## 5. Instrumentation: the seam that already exists is the wrong one

### 5.1 The trap

`/@handle` and `/@handle/:promptId` are `prerender = false` — they SSR through
the `vox-pop-public` Worker on every request — and each render already calls
`serverProxy.prompts.getCachedPromptData(promptId)`. It is very tempting to
increment there: no new client code, no new network hop, no adblock exposure.

**Do not.** Two other routes call the same proxy method for the same prompt:

| Caller | File |
| :--- | :--- |
| the page itself | `apps/public/src/pages/[handle]/[promptId].astro:20` |
| the OG card renderer | `apps/public/src/pages/og/[handle]/[promptId].png.ts` |
| the oEmbed endpoint | `apps/public/src/pages/api/oembed.ts:47` |

One Slack or Twitter unfurl is a page fetch **plus** an OG card render **plus**
an oEmbed lookup: up to three "views" and zero humans. Shared links are the
product's primary distribution surface, so this is not an edge case — it is the
common case. The failure is worse than showing nothing: a creator posts a link,
refreshes the dashboard, sees 40 views against 0 replies, and concludes the
prompt flopped.

### 5.2 The beacon

Count from the client instead. The property that makes this the right call is
the same one that makes Web Analytics bot-resistant: **crawlers do not run JS,
so they exclude themselves for free.**

```
apps/public  /@handle/:promptId  ─┐
apps/embed   player               ├─→  POST /api/v1/reach  ─→  prompt_app_state upsert
                                  ┘                        └─→  AE writeDataPoint (phase 2)
```

**Fire conditions** (all of them, or the number drifts back toward garbage):

- after first paint, on `requestIdleCallback` — never during SSR hydration;
- only when `document.visibilityState === 'visible'`, which drops Safari/Chrome
  prerender and link prefetch;
- once per prompt per session, keyed by a nonce in `sessionStorage`, so a
  refresh or a back-navigation is not a second view;
- in a request that survives the user navigating away mid-flight. *As built*
  this is `fetch` with `keepalive: true`, not `navigator.sendBeacon`: the body
  is JSON, which forces a CORS preflight, and `sendBeacon` fails silently on
  preflighted cross-origin requests (`apps/public/src/lib/reach.ts`).

**Route** (`apps/vox-pop-api/src/adapters/inbound/rest/reach.ts`, new):

```ts
// Unauthenticated by design — responders have no account (capture.web-recording).
// Precedent: resolve.ts is public and rate-limited the same way.
const reachRoute = createAppRoute({           // eslint: use-create-app-route
    method: 'post',
    path: '/reach',
    middleware: [rateLimit(RATE_LIMITS.burst)] as const,   // 20/min per IP
    // body: { promptId: string, kind: 'view' | 'listen' }
});
```

Response is the standard envelope. *As built* it is `data: { recorded: boolean }`,
always with a 200: an unknown prompt is `recorded: false`, not a 404, so the
beacon never tells an anonymous caller which post ids exist. It must **answer
cheaply and never block** — this is on the responder's critical path only in the
sense that it must not be.

### 5.3 Analytics Engine binding (phase 2)

`wrangler.jsonc` gains an `analytics_engine_datasets` binding. Because the BFF
also runs under Node (`src/index.ts`, local dev) and under Vitest, the binding
goes behind the existing port pattern — `lib/ports/bindings.ts` already selects
R2-vs-memory this way, and `adapters/outbound/memory/` already holds the fakes
the suite uses. A `ReachEventSink` port with an AE adapter and a memory adapter
keeps `npm run dev:stack` working with no Cloudflare account, which is a stated
property of the local stack.

Reading it back needs a **new secret** (`CF_ANALYTICS_API_TOKEN`, account-scoped,
Account Analytics: Read) and a separate lazily-loaded endpoint — never on the
prompt read path, which must stay a single Postgres row.

### 5.4 Unfurls, for free

The three server-side calls § 5.1 warns about are not noise if you label them
correctly. An OG card render is a *real signal*: somebody pasted this link
somewhere that unfurls it. Counting `og/[handle]/[promptId].png.ts` renders as
`unfurl_count` costs one upsert on a route that already runs, needs no client
code, and tells a creator something they currently have no way to know.

It is a **proxy, not a count of shares** — one paste can unfurl several times,
crawlers re-fetch, and some platforms never fetch at all. Label it accordingly in
the UI ("previewed 14 times") or leave it out. It must never be added to views.

## 6. What counts as a "listen"

Play-start is nearly free to measure and nearly meaningless: it fires on
scrubbing, on accidental taps, and on any autoplay path. The number creators
actually want is "someone heard enough to have heard the ask".

**Proposed:** fire `listen` once per session at **≥ 15s of cumulative playback
or ≥ 50% of duration, whichever comes first**. Prompts are short, so a fixed
threshold alone would over-count a 10-second prompt and under-count a
three-minute one.

This must be measured by the player, not inferred from a byte range: Antiphony
serves the audio (`audioUrl` is `v.embed?.url`,
`packages/bff-client/antiphony-view-adapter.ts:208`), so no Worker of ours sees
the request. § 9 covers why that is the correct boundary rather than a gap.

## 7. Data model changes

**Migration** `0008_prompt_reach_counters.sql`:

```sql
ALTER TABLE prompt_app_state
    ADD COLUMN IF NOT EXISTS view_count   integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS listen_count integer NOT NULL DEFAULT 0;
```

No backfill exists and none is possible — there is no historical source. Every
prompt starts at zero on the day this ships, which § 10 has to say out loud in
the UI.

**Wire.** `apps/vox-pop-api/src/lib/antiphony-post-view.ts` already carries the
app-state cluster onto the composed prompt view (`replyCount` at line 60);
`views` and `listens` join it there. Both sides extend the same contract, so —
per the adapter's own comment — a field added on the BFF is a **type error** in
`antiphony-view-adapter.ts` rather than a silent drop. Good: the adapter change
is forced, not remembered.

**Adapter.** `antiphony-view-adapter.ts` stops leaving `analytics` wholly
undefined and populates `{ views, listens }`, leaving `avgEngagementScore` and
`sentimentBreakdown` undefined until F4. The existing comment at line 137 needs
updating to say which half is now live — an inaccurate comment there is what
made § 1.2 take a while to establish.

## 8. Abuse, and the constraint it imposes

An unauthenticated endpoint that increments a counter is trivially inflatable by
anyone who can read the network tab. The mitigations are all soft:

- `RATE_LIMITS.burst` (20/min) per IP, via the existing Postgres limiter;
- reject `promptId`s that do not resolve to a live prompt;
- one-per-session nonce (client-side, so it deters accident, not intent).

None of that is a real defence, and the design should not pretend otherwise.
The constraint that follows is the important part:

> **Reach numbers are advisory. Nothing that spends money, gates a tier, bills a
> customer, or feeds ranking may ever read `view_count` or `listen_count`.**

A creator inflating their own view count harms only their own read of their own
data. That is an acceptable failure. It stops being acceptable the moment any of
those numbers becomes an input to something else, so the boundary is stated here
rather than rediscovered later.

## 9. Boundary check: this is ours, not Antiphony's

`CLAUDE.md`'s test — *is this a fact about the audio bytes, or a fact about how
an audience behaved toward them?* — puts this on our side explicitly. The
boundary table lists **"Listens, likes, plays, shares"** in the Vox Pop column.

So the fact that Antiphony serves the bytes and we cannot observe playback
server-side (§ 6) is not an architectural gap to be fixed upstream. It is the
boundary working: Antiphony holds a fact about the file, the *app* holds the
fact about the audience. Antiphony has no play counting today and, on this
reading, should not grow one for our sake.

## 10. UI

In `PromptDetailPanel`, above the existing (currently empty) sentiment section:

```
REACH
 Views 240   ·   Listens 88   ·   Replies 12
 ────────────────────────────────────────────
 5% of viewers replied
```

Three rules:

1. **A rate on a small n is a lie with a decimal point.** Below a floor
   (proposed: 25 views) render counts only, no percentage. "33% reply rate" on
   n=3 will be acted on, and it should not be.
2. **Zero must not read as failure.** A prompt published before this ships has
   `views: 0` forever and its reply count proves the views happened. Prompts
   whose `createdAt` precedes the ship date render "not tracked" rather than
   "0" — otherwise the feature's first impression is every historical prompt
   looking dead.
3. **Distinguish "nobody came" from "nobody replied".** 0 views and 0 replies is
   a distribution problem; 240 views and 0 replies is a prompt problem. The copy
   should say which one it is — that is the entire point of § 1.

## 11. Privacy

When this was written, `apps/public/src/pages/privacy.astro` disclosed only
*"**Usage data** — Standard analytics such as page views and feature usage to
improve the product."* Phase 1 replaced that with a specific line (now line 33):

> *"**Prompt views** — We count how many times each prompt page is viewed and
> show the count to the creator. The count isn't linked to who viewed it."*

It names **views only**. Phase 2 has to extend it to listens, and phase 4 to
link previews, in the same change that starts counting them. It covers this
**as long as it stays aggregate**. The design holds to:

- no cookie, no `localStorage` identifier, no cross-page or cross-prompt id (the
  § 5.2 nonce is `sessionStorage`, per-prompt, and never sent to a second prompt);
- no IP stored — the rate limiter's existing bucket is transient and already
  covered;
- counts per prompt, never per visitor. **No unique-visitor metric.** That is a
  different product with a different disclosure, and it is not worth it here.

With those held, this needs **no policy change and no consent banner**, on a
surface (`apps/public`) where responders are anonymous by design.

## 12. Verification

Every claim § 1 makes about the tree **as it was before phase 1**, reproducible
against a pre-2026-09-06 checkout. Run today, most of these find phase 1's code
instead, which is the point:

```bash
# The two fields exist and nothing writes them
grep -rn "listens" --include=*.ts apps packages | grep -v node_modules
#   → two hits, neither a write: packages/shared/types/views.ts (the schema
#     itself) and one unrelated prose string in apps/public/src/copy/landingCopy.ts

# The whole analytics block is left undefined on composed reads
grep -n "analytics" packages/bff-client/antiphony-view-adapter.ts
grep -rn "analytics" apps/vox-pop-api/src --include=*.ts   # → no hits

# Three routes share the proxy call that makes server-side counting wrong
grep -rn "getCachedPromptData" apps/public/src

# The counter table and its increment pattern already exist
grep -n "prompt_app_state" -A 8 apps/vox-pop-api/migrations/0001_wave1_leaf_adapters.sql
```

## 13. Phasing

| Phase | Scope | Needs Cloudflare? |
| :--- | :--- | :--- |
| **1 — views** | migration, `POST /reach`, beacon in `apps/public`, wire + adapter, funnel UI with the § 10 rules | **No** |
| **2 — listens** | player threshold (§ 6) in `apps/public` + `apps/embed`; the embed's *view* beacon, which phase 1 also never sent; the privacy line (§ 11) | No |
| **3 — trend** | AE binding behind a port, `CF_ANALYTICS_API_TOKEN`, lazy sparkline endpoint | Yes (AE) |
| **4 — unfurls** | `og` route upsert, distinct UI label (§ 5.4) | No |

Phase 1 is the one that changes a decision a creator makes. Phases 3 and 4 are
additive and independently droppable.

### 13.2 What phase 1 actually landed

| Piece | Where |
| :--- | :--- |
| Nullable counters on the existing table | `apps/vox-pop-api/migrations/0008_prompt_reach_counters.sql` |
| `bumpPromptReach` / `startPromptReach` | `apps/vox-pop-api/src/adapters/outbound/postgres/prompt-app-state.ts` |
| The public beacon | `apps/vox-pop-api/src/adapters/inbound/rest/reach.ts` |
| `views`/`listens` on the composed wire | `apps/vox-pop-api/src/lib/antiphony-post-view.ts` + the three composition sites |
| `analytics` populated at last | `packages/bff-client/antiphony-view-adapter.ts` |
| The client beacon | `apps/public/src/lib/reach.ts` |
| The § 10 display rules | `packages/shared/types/prompt-performance.ts` |
| The panel section | `apps/web/src/components/features/dashboard/panels/PromptDetailPanel.tsx`, and since then `apps/mobile/src/components/PromptPerformance.tsx` |

Three things came out differently from the design above, all of them tightenings:

**The counters are nullable, and the ship-date constant is gone.** § 7 proposed
`NOT NULL DEFAULT 0` plus a UI rule keyed on `createdAt` vs. a hardcoded ship
date. Nullable columns say the same thing without the constant: `NULL` *is*
"never observed". `view_count IS NULL AND reply_count > 0` then discriminates
"predates tracking" from "nothing has happened yet" exactly, with no date to
maintain. The cost is that every increment needs `COALESCE(…, 0) + 1`, because
`NULL + 1` is `NULL` — a counter that silently never leaves zero. There is a
test pinning that specific failure.

**The beacon verifies before it inserts.** § 5.2 described one upsert. That
would have let an unauthenticated caller create unbounded rows in
`prompt_app_state` keyed by any string they liked. The route now bumps first
and only asks Antiphony whether the post is real when there is no row to bump —
so the check can only run on a prompt's *first* view, and the common path stays
a single UPDATE with no upstream call.

**Listens are wired end-to-end except for the client.** The column, the port,
the route's `kind` enum and the panel tile all handle listens; nothing sends
one. That is phase 2, and it is now a client-only change, plus the privacy
line (§ 11).

**The beacon is `fetch` + `keepalive`, and only `apps/public` sends it.** § 5.2
named `navigator.sendBeacon`; see the note there for why it is not. The § 5.2
diagram also shows `apps/embed` sending views. It does not: an embedded prompt
is never counted. `https://embed.voxpop.audio` is already in the BFF's
`ALLOWED_ORIGINS`, so adding it is client-side work too.

### 13.1 Ship checklist

- ✅ `docs/features.yaml` row (`dashboard.prompt-reach`, `paid: false`). No
  `FeatureIdSchema` member — it names no gate.
- ✅ New route uses `createAppRoute` (`eslint-rules/use-create-app-route.mjs`),
  and is pinned in `openapi-contract.test.ts`'s two public-route lists — that
  test is how a route that should have been authenticated gets caught.
- ✅ `antiphony-view-adapter.ts`'s F4 comment corrected; it now says which half
  of `analytics` is live and which is still F4's.
- ☐ AE adapter (phase 3) must ship with its memory twin so `npm run dev:stack`
  still needs nothing but Node 26.
- **Antiphony needs no change, for any phase.** Verified, not assumed: the
  beacon only reads the existing `GET /api/v1/posts/{postId}`, and nothing in
  `packages/shared/types/` is `.strict()`, so the BFF extending the post view
  with app-layer fields is contract-safe. Per CLAUDE.md's boundary table
  ("Listens, likes, plays, shares") reach is ours by construction — the platform
  holds facts about the bytes, the app holds facts about the audience.

## 14. Open questions

1. **Listen threshold** (§ 6) — is 15s-or-50% right for the prompt lengths
   actually being published? Should be checked against real durations, not
   guessed.
2. **The small-n floor** (§ 10) — 25 views is a guess. It wants one look at the
   distribution of views-per-prompt after phase 1 has run a fortnight.
3. **Unfurls** (§ 5.4) — genuinely useful signal, or a number creators will
   misread as shares? Cheapest of the four phases and the easiest to cut.
4. **Does the F4 rollup change this?** If `avgEngagementScore` /
   `sentimentBreakdown` land soon, the panel gets crowded and the funnel may
   want to be its own section rather than a row above the sentiment bar.

## 15. What this does not do

- It does not measure unique visitors, sessions, or returning listeners.
- It does not attribute traffic to a campaign, a UTM, or a specific share link.
- It does not make the prompt-level sentiment rollup work (§ 1.2 is a separate
  piece of work — this spec only stops reach from waiting on it).
- It does not give the numbers enough integrity to bill, gate, or rank on (§ 8).
