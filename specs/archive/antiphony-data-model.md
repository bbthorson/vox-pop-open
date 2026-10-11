---
status: archived
last_validated: 2026-07-16
---

# Antiphony Canonical Data Model (archived 2026-10-11)

> **Archived.** The 2026-06-25 design session that produced the `dev.antiphony.*` model. It has
> since been built, in the standalone `bbthorson/antiphony` repo, which is authoritative for the
> protocol. Its § 4 stance ("permissioned data doesn't fit; defer") is superseded: Antiphony
> adopted atproto spaces, and Vox Pop puts each prompt's replies in one
> ([`../organizations.md`](../organizations.md) § 5).

> **Status:** Design — decisions captured from the 2026-06-25 design session. Some sub-points are
> explicitly open (see §12). No code yet; this is the source of truth to review *before*
> implementation.
>
> **Companion docs:** [`antiphony.md`](antiphony.md) (the carve-out/rename), and
> [`data-separation.md`](../data-separation.md) (the tier model this refines — see §3).

## 1. Principles (the through-line)

Every decision below follows from four principles:

1. **Antiphony is a *simple* call-and-response platform; apps extend it.** The canonical data
   model holds the audio primitive and its universal derivations — nothing a specific product
   invents on top.
2. **Adopt AT Protocol primitives where they exist; contribute only the audio-shaped gap.** Posts,
   threading, embeds, labels, identity, blobs — all already exist in atproto. Antiphony reuses
   them and adds the *one* thing the ecosystem lacks: a standard **audio embed**.
3. **Lean canonical records.** Derived data and product-specific data live in other layers (§3),
   never on the canonical record. A self-hoster running just core-api sees clean records with no
   phantom `null` fields.
4. **AT-Proto-lexicon-shaped now; PDS/federation deferred but eventual.** Records are modeled in
   atproto lexicons today so they're federation-ready later, but Antiphony runs as a centralized
   multi-tenant store for now (§4).

## 2. Topology & tenancy

- **Open-source SaaS.** One Antiphony instance the operator runs (Vox Pop + Bardcast share the
  operator's instance); others self-host their own.
- **Multi-tenant, app-scoped isolation by default.** Records are attributed to the **origin app**
  that created them; an app's AppView sees only its own records. Bardcast does not see Vox Pop's
  prompts/replies, and vice versa.
- **Directional sharing grants.** Cross-app visibility is an explicit, **one-way** permission
  ("App A's records may surface in App B's view"), off by default, enforced at the query/AppView
  boundary. A grant exposes the **canonical layer only** (records + platform enrichment); app
  enrichment never crosses (§3).
- This is *centralized* multi-tenancy — the inverse of atproto's open-by-default firehose. That's
  a deliberate choice and a reason PDS/federation is deferred (§4).

## 3. The three data layers (ownership)

This refines [`data-separation.md`](../data-separation.md) §3 by adding the **ownership axis** that
a second consumer (Bardcast) forces: enrichment is no longer one undifferentiated tier-2 bucket.

| Layer | Owner | Contents | Storage |
|---|---|---|---|
| **Canonical record** | Antiphony | User input only: text, audio blob, title, reply refs, self-labels, timestamps, **origin-app attribution** | Antiphony's store, lexicon-shaped |
| **Platform enrichment** | Antiphony | Universal derivations of the audio primitive: **transcript, denoised audio, waveform peaks** | Antiphony enrichment namespace; surfaced into views |
| **App enrichment** | each consuming app | Product-specific derivations: Vox Pop → sentiment/energy/engagement scores (AI summary/labels until 2026-10-07), social-video; Bardcast → character attributes | **the app's own store/AppView, keyed by the record's `at://` URI** — never in Antiphony |

**Rule:** Antiphony provides the audio primitive + its universal text/clean-audio derivations.
Everything a product invents on top is the product's, stored by the product, keyed by record id.
`@antiphony/shared` therefore defines only the first two layers; each app defines its own
enrichment types in its own package (`@vox-pop/*`, Bardcast's), never in `@antiphony/shared`.

### What moves OFF today's canonical record

Current `PromptRecord` conflates all three layers. Under this model the following **leave** the
Antiphony canonical record:

- `aiSummary`, `aiLabels` → Vox Pop app enrichment
- `socialVideo*` → Vox Pop app enrichment (and a *stopgap* — see §5)
- `moderation` → atproto labels (§8)
- `analytics`, reply counts, follower arrays, notification counts → app enrichment / AppView
- `transcription`, `waveformPeaks` → **platform** enrichment, surfaced via the audio embed (§5, §7)

What remains canonical: text, title (prompts), the audio embed, reply refs (replies),
self-labels, origin attribution, timestamps.

## 4. AT Protocol stance

- **Now:** use atproto **lexicons** (record shapes) + **Bluesky identity** (DIDs / OAuth). Already
  in place (`lexicons/`, `com.voxpop.*` NSIDs).
- **Deferred:** becoming a **PDS** / federating. Federation is an *eventual* Antiphony goal, but:
  (a) the atproto permissioned-data spec is a rough, unshipped proposal whose access model
  (symmetric member spaces) doesn't match our directional app-sharing; (b) PDS infra (user repos,
  signing, firehose, OAuth) is large; (c) our topology (operator runs one shared instance) doesn't
  need it yet. Keeping records lexicon-shaped is the **migration bridge** for when it does.
- **Net:** atproto for *identity + record vocabulary*; Antiphony owns *storage, tenancy, sharing*.

## 5. The audio embed — Antiphony's protocol contribution

Bluesky's embed types are `images`, `video`, `external` (link card), `record` (quote),
`recordWithMedia`. **There is no audio embed.** Audio-first content (podcasts, voice notes,
call-and-response) has no standard attachment in atproto. **Defining one is Antiphony's
contribution to the ecosystem** — not just our record type, but a primitive others can adopt.

```jsonc
// <antiphony-ns>.embed.audio  (a record-embed lexicon)
{
  "audio":      "blob (accept: audio/*)",   // the bytes, content-addressed by CID
  "durationMs": "integer (optional)",       // milliseconds — see unit note below
  "alt":        "string (optional)",        // USER-authored short description (like image alt)
  "transcript": "{ segments: [{ startMs, endMs, text }], text? } (optional)", // TIMED — see below
  "waveform":   "[number] or blob (optional)"        // visual peaks
}
```

Design it deliberately — because others may use it, it's a public protocol artifact, not an
internal field. (Precedent: bsky's `video` embed carries `captions` *in the embed*.)

Two deliberate choices (Gemini #676 review):

- **Duration is milliseconds (`durationMs`).** Today's DB uses `audioDurationSec` (seconds); the
  DB nuke (§11) retires that, so the public lexicon standardizes on ms for precision. Pick one and
  hold it — mixing units across the platform is a latent bug source.
- **Transcript is *timed*, not a plain string.** A bare string can't drive an interactive audio
  player (synced scrubbing/highlight) or good accessibility. Model it as **segments**
  (`{ startMs, endMs, text }[]`) with an optional concatenated `text` rollup for simple consumers —
  the audio analogue of bsky's WebVTT captions. This is the shape the transcript **enrichment
  record** carries (§3), surfaced into the embed at read time (§7).

### Relationship to the social-video stopgap

The existing social-video generation service exists **only because atproto has no audio embed** —
it renders audio into a video so it can ride bsky's `video` embed. This audio-embed lexicon is its
**long-term replacement**: once audio embeds exist (and especially if the ecosystem adopts this
model), the social-video service is retired. Track it as deprecated-on-arrival.

## 6. The post lexicon (Bluesky-mirrored)

**Mirror `app.bsky.feed.post`'s field structure** so Antiphony posts are maximally legible to any
atproto tooling — same field names/shapes — differing only in NSID and the audio embed. Then add
`title`.

```jsonc
// shared shape
{
  "text":      "string",                    // USER-authored (NOT the transcript — see §7)
  "title":     "string (optional)",         // prompts have it; replies don't
  "embed":     "<ns>.embed.audio | app.bsky.embed.external | app.bsky.embed.record | <ns>.embed.recordWithAudio (optional)",
  "reply":     "{ root: StrongRef, parent: StrongRef } (optional)",  // replies have it
  "langs":     "[string] (optional)",
  "labels":    "com.atproto.label.defs#selfLabels (optional)",       // author content warnings
  "createdAt": "datetime"
  // author = the repo DID, not a field
}
// StrongRef = { uri: at-uri, cid: string }  — content-addressed, portable
```

### Discriminator: prompt vs reply

Fixed after Gemini #676 (a title-less, reply-less record was unclassifiable under the old
"title ⇒ prompt" rule):

- **`reply` present → reply; absent → prompt.** `reply` presence is the *only* discriminator.
- **`title` is an optional *prompt feature*, not a discriminator.** A title-less audio prompt is
  still a prompt (it has no `reply`).
- The **AppView denormalizes an explicit indexed `kind: 'prompt' | 'reply'`** (derived from `reply`
  presence at index time) — so "list an author's prompts" is a cheap composite-index query, never a
  runtime presence/existence check (§6 collection note).
- `text` is **user-authored** in both — the prompt's typed description/question, or an optional
  reply caption (often empty for pure-audio replies). The **transcript is not here** (§7).

### Open modeling decision: one collection or two

| Option | Shape | Trade-off |
|---|---|---|
| **A — two lexicons** | `<ns>.audio.prompt` + `<ns>.audio.reply`, sharing the shape above | Idiomatic atproto (records organize by collection); "list all prompts" = list a collection; clearer semantics. Matches today's NSIDs. |
| **B — one `<ns>.audio.post`** *(operator leans)* | single collection, `reply` presence discriminates (replies have it; prompts don't) | Pure bsky ("a post is a post"). Trade-off: "list prompts" filters by the denormalized `kind`, not a dedicated collection — cheap with the right index. |

**Operator leans B (`.post`)** — one post collection, **`reply` presence** discriminates
prompt-vs-reply (not `title` — see the discriminator note above). "List all prompts for an author"
stays cheap because the **AppView denormalizes an indexed `kind`** — this is exactly how bsky lists
root-vs-reply posts at scale, so the pattern is proven.

### Threading (replaces the flat `promptId`)

Replies carry **StrongRef** `reply.{root, parent}` (uri + cid) instead of today's flat
`promptId: string`. A flat id is meaningless off our store; a StrongRef is portable and
content-addressed — required for federation, and it gives real reply-to-reply threading for free
(`root` = the prompt, `parent` = the prompt or the reply being answered).

### Reply gating — who can reply (interaction control, *not* moderation)

Replies-as-posts add a **third axis** that's easy to conflate with the other two — keep them
separate:

| Axis | Question | Mechanism |
|---|---|---|
| **Visibility** | who can *read* it | tenancy (`originAppId`) + viewer-state (§2) |
| **Reply gating** | who can *write a reply* | **this subsection** — atproto's `threadgate` / `postgate` territory |
| **Moderation** | content *classification* | atproto **labels** (§8) — a different concern |

The call-and-response shape is **intentionally shallow**: a prompt (root) draws replies from an
audience, but a reply is **not** an open thread anyone can pile onto. Threading still works
(StrongRef `root`/`parent` above) — gating just restricts *who* may use it.

**Default rule — enforced structurally by the AppView (no separate gate record required):**

> A post may reply to a `parent` **iff**:
> - the `parent` is the **prompt** (thread-root) → the author is permitted by the prompt's
>   **audience policy** (the app's "who may respond to the call"); **or**
> - the `parent` is a **reply** → the author is one of that branch's **two participants** — the
>   **creator** (thread-root author) and the **responder** who authored the *top-level* reply that
>   opened the branch. No third party.

So the audience can answer the prompt, and each top-level reply becomes a **participant-only
sub-thread**: a bounded creator ↔ responder back-and-forth no one else can join. That's what makes
a Vox Pop reply a private 1:1 with the creator rather than a public comment.

The branch participants are `{ creator, branch responder }` — **not** `{ root author, parent
author }`. Past the second turn the immediate `parent` author is usually the creator again, so
keying off it would lock the responder out of their *own* thread (creator replies, responder can't
answer back). The AppView keeps the check O(1) by **denormalizing the participant pair onto each
post** at write time — inherited from the parent down the branch, the same way it denormalizes the
indexed `kind` — so enforcement is a field comparison, never a thread walk.

**Core vs app** (per [`docs-content-scope.md`](https://github.com/bbthorson/antiphony/blob/master/specs/docs-content-scope.md)):
- **Core/protocol** owns the *mechanism*: the AppView enforces the participant rule at **write
  time** (`POST /api/v1/posts` rejects a reply whose author isn't permitted) and exposes
  **`viewer.canReply: boolean`** (+ optional `replyDisabledReason`) on `AudioPostView`, so
  clients render the reply affordance correctly. This rides the existing viewer-state pattern.
- **App-layer** owns the *policy*: "replies are participant-only private threads" is **Vox
  Pop's** default; another app (Bardcast) could opt into open public threads.

**Escape hatch (deferred — not built now):** when an app needs explicit, non-default control,
reuse `app.bsky.feed.threadgate` on the *prompt* for the audience policy, plus a small Antiphony
rule (e.g. `#participants` = `{ root author, parent author }`) for the reply depth. The structural
AppView default covers Vox Pop today; the gate record is the override path once a second app needs
it.

### Embed usage rules (avoids circular rendering)

- **`<ns>.embed.audio`** → the audio attachment.
- **`<ns>.embed.recordWithAudio`** → quote *another record* **and** attach audio (the audio
  analogue of `app.bsky.embed.recordWithMedia`; added per Gemini #676 so "quote + audio" is
  expressible).
- **`app.bsky.embed.record`** (StrongRef quote) → reference *another atproto/Antiphony record*.
- **`app.bsky.embed.external`** → *off-network* web links only.
- Never represent your own audio or your own records as an `external` card — that's the only path
  to recursive card-of-a-post rendering.

## 7. Transcript & text placement

Settled by the `alt`/`captions` precedent: keep the human's words and the machine's words in
different slots.

- **`text`** = user-authored text (bsky-semantic). Never the transcript.
- **`<ns>.embed.audio.alt`** = optional user-authored short description (like image `alt`).
- **`<ns>.embed.audio.transcript`** = **platform enrichment** — the spoken words (like video
  `captions`).

You never have to disambiguate typed-vs-spoken, and the transcript stays federation-legible by
traveling in a standard slot of the audio embed.

**Open sub-decisions:**
- *Where it's stored* — transcript is *derived*, so (i) stored on the embed directly (simple,
  slightly impure — but bsky stores captions on the record, so there's precedent), or (ii) in the
  enrichment namespace and lifted into the embed at read/hydration time (pure, more orchestration)?
- *How it's generated* — leaning toward a **web LLM API** (transcription via a hosted model), but
  very undecided. Affects whether it's a synchronous platform-enrichment step or an async job.

See §12.

## 8. Moderation via atproto labels

Use atproto's **labeling layer** instead of a `moderation` field on the record.

- A **labeler** (service account) emits labels on a record's `at://` URI; clients filter by the
  labelers they trust + user prefs. The canonical record stays clean.
- Maps onto the ownership model: **Antiphony runs a baseline labeler** (automated safety); **each
  app runs its own labeler** for its policy — composable and directional, like §2's sharing.
- Records may still carry author-applied **self-labels** (`com.atproto.label.defs#selfLabels`) —
  that's user input, so it stays on the record (§6).
- **Caveat:** labels are *advisory* (client-applied filtering). Hard moderation (legal takedown,
  CSAM) still needs **source-side enforcement** (delete/hide at Antiphony). Labels for
  filtering/preferences; hard deletes for legal — both, not either.

## 9. NSID namespace

Today: `com.voxpop.audio.prompt` / `.reply` / `com.voxpop.actor.profile` — Vox Pop's namespace.
These are the **platform's** record types, so they move to Antiphony's namespace: the **reverse-DNS
of whatever domain Antiphony is hosted under** (gated on the still-open Antiphony domain decision in
[`antiphony.md`](antiphony.md) Phase 0). Example, if the domain were `antiphony.fm`:

- `fm.antiphony.audio.prompt`, `fm.antiphony.audio.reply` (or `.audio.post` — §6)
- `fm.antiphony.embed.audio`
- `fm.antiphony.actor.profile`

This NSID migration is heavy (every record `$type` + stored data) — but the **DB nuke for beta**
(§11) removes the migration cost entirely.

## 10. Package / schema consequence

- **`@antiphony/shared`** exports only canonical-record + platform-enrichment shapes (lexicon
  codecs, the audio embed, the post/prompt/reply records, the basic profile view). It is the
  publishable contract (see [`antiphony.md`](antiphony.md) Phase 2.5).
- **Each app** defines its own enrichment + extended-view types in its own package — `@vox-pop/*`
  for sentiment/summary/social-video; Bardcast's package for character attributes. They import
  `@antiphony/shared` and extend the base views; they never add fields to it.

## 11. Migration & client impact

- **DB nuke for beta.** The current database will be reset before beta testing → **clean redesign,
  no back-compat tax.** We model the federation-shaped schema directly.
- **Web views need significant rework.** Moving to bsky-mirrored posts + StrongRef threading +
  embed-carried transcripts + label-based moderation breaks current Vox Pop views. Acceptable —
  solo tester today; this is downstream client work, not a blocker on the schema.
- **Social-video service** is retired when the audio embed lands (§5).

## 12. Open questions / decisions pending

1. **One post collection vs two** (`<ns>.audio.post` vs `.prompt` + `.reply`) — §6. **Operator
   leans one (`.post`)**; validate prompt-listing stays cheap.
2. **Transcript** — (a) storage: on the embed vs enrichment + read-time lift; (b) generation:
   leaning a web LLM API, undecided (sync platform step vs async job) — §7.
3. **Exact NSID namespace** — gated on the Antiphony domain decision (§9).
4. **Origin-app attribution shape** — a canonical field on the record vs a tenancy wrapper; relate
   to the existing "door"/channel-origin metadata in `data-separation.md` §2.
5. **Shared-content scoping** — when records are isolated per app, the exact attribution/filter key
   (origin app id? org? author?) — §2.

## 13. Decision log (2026-06-25)

- Antiphony = open-source multi-tenant SaaS; app-scoped isolation + **directional** sharing grants.
- Enrichment ownership splits **platform** (transcript/denoise/waveform) vs **app** (sentiment,
  character attrs, social-video) — app enrichment external, keyed by record id.
- atproto **lexicons + identity now**; **PDS/federation deferred** (eventual goal).
- Define **`<ns>.embed.audio`** — Antiphony's audio-attachment contribution; supersedes the
  social-video stopgap.
- **Bsky-mirrored post** (`text`, `reply.{root,parent}`, `embed`) + `title`; discriminators
  title⇒prompt, reply⇒reply; **StrongRef** threading replaces flat `promptId`.
- `text` = user-authored; **transcript lives in the audio embed** (alt = user, transcript = machine).
- **Moderation via atproto labels**, not a record field; baseline + per-app labelers; self-labels stay.
- NSID moves `com.voxpop.*` → Antiphony namespace (reverse-DNS of the Antiphony domain).
- **DB nuke for beta** removes migration cost — redesign clean.

### Addendum (2026-06-27)

- **Reply gating = a third axis**, distinct from visibility and from labels (§6 "Reply gating").
  Replying to the **prompt** = the app's audience policy; replying to a **reply** = the branch's
  two participants `{ creator, branch responder }` (NOT `{root, parent}` author — that breaks past
  turn 2), denormalized per-post. Enforced **structurally by the AppView** at write time and
  surfaced as **`viewer.canReply`** on the view.
  The *mechanism* is core; the *policy* is app-layer (Vox Pop default = a private creator ↔
  responder 1:1). `app.bsky.feed.threadgate` reuse is the deferred override path, not built now.
