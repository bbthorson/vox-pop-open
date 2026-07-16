# Antiphony Roadmap & Handoff

> **Pick up here.** Written 2026-06-25 at the end of a long design session, for resuming cold.
> Companion specs: [`antiphony.md`](./antiphony.md) (carve-out/rename), and
> [`antiphony-data-model.md`](./antiphony-data-model.md) (the canonical data model). Read both
> before starting Stream 1.

## Where we are (done / in-flight)

**Carve-out (renaming Vox Pop Core → Antiphony):**
- ✅ npm org `@antiphony` reserved.
- ✅ Firebase project **`antiphony-core`** created (Blaze, APIs enabled, Firestore `(default)` in
  `us-east4`). Empty reference deploy. Display name "Antiphony", project# 636106936349.
- ✅ **#674 merged** — renamed `@vox-pop/{core,shared,core-api}` → `@antiphony/*` across the repo.
- ✅ **#675 merged** — `@antiphony/shared` made publishable (subpath `exports`, `files`, drop
  `private`). **GATE: do NOT `npm publish` until the dual-build PR lands** (CJS-only dist has a
  zod dual-package hazard for external ESM consumers — Gemini HIGH, accepted-deferred).
- ✅ **#676 merged** — the data-model spec (`antiphony-data-model.md`), with 4 Gemini fixes
  applied (timed transcript, ms duration, recordWithAudio, reply-presence discriminator).
- 🔶 **#677 open** — this roadmap (split out after #676 merged).
- ⏳ Antiphony **domain** still unpicked (gates NSID namespace + DNS + docs domain).

**Mirror clone** for public-repo edits: `~/Code/personal/vox-pop-core` (its root build script was
made path-based so the rename couldn't break prod — already pushed).

## Conceptual foundations (decided this session — they drive Stream 1)

1. **Record = public, identical for everyone.** atproto records carry **no owner-only fields**
   (private repos are an unshipped proposal). So the canonical record is lean + public.
2. **Viewer-relative data lives on the VIEW, not the record.** atproto lexicons separate `record`
   types (stored, public) from `view` types (AppView-computed, per-viewer). The pattern is a
   **`viewer` / `#viewerState` sub-object** (bsky: did-I-like/repost/follow/block). "Owner vs
   anyone else" is a view-computation concern, keyed off the caller's auth.
3. **Private owner data = separate authed endpoints**, never embedded in a content view a stranger
   can also request (bsky's `getPreferences` pattern). So `phone/email/settings/CRM/unread-counts`
   leave the post payload entirely.
4. **Enrichment = typed lexicon records** referencing the post by StrongRef (the like/label/feedgen
   pattern), **owned by namespace**: platform enrichment (transcript/denoise/waveform) in
   Antiphony's namespace + `@antiphony/shared`; app enrichment (sentiment, character-attrs,
   social-video) in each **app's** namespace/package, never in `@antiphony/shared`.
5. **Moderation = atproto labels** (labeler services), not a record field. Antiphony baseline
   labeler + per-app labelers. Self-labels stay on the record.
6. **The audio embed (`<ns>.embed.audio`) is Antiphony's protocol contribution** — atproto has no
   audio embed. Timed transcript, ms duration, waveform, blob-referenced audio. Supersedes the
   social-video stopgap.
7. **What Antiphony *truly is*** (once the data is "just atproto"): not a data model, but
   **audio-processing services (transcription/denoise/waveform) + capture doors (telephony/web/
   embed) + the audio lexicon + an opinionated call-and-response AppView + managed hosting.** The
   data disappearing into atproto = maximal interop; the moat is the services + the standard + ops.

## ✅ Strategic fork — RESOLVED 2026-06-26: centralized now, federation-ready

**Decision: centralized multi-tenant AppView with atproto-shaped records (ship now), federation as
the eventual option the lexicon shape preserves.** (Chose this over federated-native.) Consequences
for Stream 1:
- **origin-attribution is REAL** → storage-layer indexed field, NOT in the lexicon (it's
  centralized-tenancy metadata, meaningless once federated).
- **directional sharing-ACL is REAL** → one-way grants enforced at the AppView boundary; app-scoped
  isolation by default.
- **records stay atproto-*shaped* but stored centrally** (one shared instance: Vox Pop + Bardcast);
  the lexicon shape keeps the PDS/federation door open for later.

## Open decisions that gate Stream 1 (from `antiphony-data-model.md` §12)

- [x] **Strategic fork** (above) — RESOLVED: centralized now, federation-ready. → origin-attribution
      is a real indexed storage field; directional sharing-ACL is real.
- [x] **Antiphony domain** → RESOLVED 2026-06-26: **`antiphony.dev`** → NSID authority
      **`dev.antiphony`** (mirrors `app.bsky.*`; keeps the `audio.`/`embed.`/`actor.` grouping).
      Grab `antiphony.audio` as a brand/marketing redirect. Lexicon types:
      `dev.antiphony.audio.post`, `dev.antiphony.audio.transcript`, `dev.antiphony.embed.audio`,
      `dev.antiphony.embed.recordWithAudio`, `dev.antiphony.actor.profile`.
- [ ] **One `.post` collection vs two** — leaning `.post` (reply-presence discriminator + indexed
      `kind`); basically decided, just ratify.
- [ ] **Transcript**: storage (on embed vs enrichment-record + read-time lift) + generation
      (leaning a web LLM API — provider/cost undecided).
- [ ] **Origin-attribution shape** — recommended: storage-layer indexed field, NOT in the lexicon
      (it's centralized-tenancy metadata, meaningless when federated).
- [ ] **Scoping key** — app / org / author (product intent).

---

## Stream 1 — Redefine the public zod schemas / lexicons

Turn `antiphony-data-model.md` into code. **DB will be nuked for beta → no migration; redesign
clean.** This is the biggest stream.

- [ ] Resolve the gating decisions above (or proceed with the recommended defaults).
- [ ] **Lexicons** (`lexicons/`): rename `com.voxpop.*` → `dev.antiphony.*`; define
      `dev.antiphony.audio.post` (single collection, `reply`-discriminated), `dev.antiphony.embed.audio`
      (blob, `durationMs`, `alt`, timed `transcript` `{ segments: {startMs,endMs,text}[], text? }`, `waveform`),
      `dev.antiphony.embed.recordWithAudio`, `dev.antiphony.actor.profile`, and the
      platform-enrichment record lexicons (e.g. `dev.antiphony.audio.transcript`) referencing the
      post by StrongRef.
- [ ] **`@antiphony/shared` records** (`packages/shared/types/records.ts`): canonical post =
      lean/public — `text` (user-authored), `title?`, `embed`, `reply?` (StrongRef root/parent),
      `selfLabels?`, `createdAt`. **Strip**: `aiSummary`, `aiLabels`, `socialVideo*`, `moderation`,
      `analytics`, reply/follower/notification counts, transcript (→ enrichment), `promptId` flat
      ref (→ StrongRef).
- [ ] **`@antiphony/shared` views** (`views.ts`): `record`-shaped + a **`viewer`/`#viewerState`**
      sub-object for per-viewer relationship; `profileViewBasic` + `viewer`. Public view is the
      default; owner-extra comes via `viewer` state + separate authed endpoints (not fat records).
- [ ] **Move app-specific schemas OUT** of `@antiphony/shared` into app packages (`@vox-pop/*`,
      future Bardcast pkg): sentiment, summary, labels, social-video, CRM — as the app's own
      enrichment lexicons/records keyed by the post's `at://` URI.
- [ ] **Moderation** → atproto labels; delete the `moderation` field; sketch the baseline labeler.
- [ ] **core-api routes + hydration** (`apps/core-api`): emit the new record/view shapes; lift
      platform-enrichment records (transcript) into `embed.transcript` at read time; compute
      `viewer` state from auth.
- [ ] Update seed/dev data + tests to the new shapes.

## Stream 2 — Fully separate Antiphony

Complete the carve-out (`antiphony.md` Phases 2.5–4).

- [ ] **Dual-build PR** (the publish gate): make `@antiphony/shared` emit dual ESM/CJS
      (`dist/esm` + `dist/cjs`, conditional `exports`, `typesVersions`) — needs `tsup`/esbuild
      since source uses extensionless imports. Then it's safe to publish.
- [ ] **`npm publish @antiphony/shared`** (needs an npm automation token) — the Bardcast-enabling
      deliverable. (`@antiphony/core` publish deferred until it has substance.)
- [ ] **Phase 3 — repo rename** `bbthorson/vox-pop-core` → `bbthorson/antiphony` + fix hardcoded
      refs: `sync-public-core.yml` (×2 URLs), `scripts/sync-public-core.sh`,
      `post-deploy-smoke.yml`, `notify-sync-failures.yml`, `docs/4b-carveout-runbook.md`. (GitHub
      redirects keep the deploy chain alive; verify `PUBLIC_REPO_TOKEN` PAT survives.)
- [ ] **Carve `embed` / `embed-ui` / `design-tokens` out** of the Antiphony repo (they're Vox Pop
      UI, not infra) — remove from `SUBTREES`, re-home (keep embed's Firebase Hosting deploy working).
- [ ] **Phase 4 — reference deploy** on `antiphony-core`: App Hosting backend wired to the renamed
      repo, its own Secret Manager entries, Storage bucket, Auth providers, custom domain + cert.
- [x] **Pick the Antiphony domain** — DONE: `antiphony.dev` (NSID `dev.antiphony`). Still TODO:
      register it (+ `antiphony.audio` redirect), wire DNS, point the docs domain.

## Stream 3 — Relocate + regenerate the docs site

One docs site, generated from core-api, traveling with Antiphony.

- [ ] **Move the Astro/Starlight app** from the mirror root `docs/` → **`apps/core-api/docs/`** (a
      nested non-workspace package, like `functions/`; its own install/build). Now it auto-syncs
      with the `apps/core-api` subtree.
- [ ] Update `copy-openapi.mjs` path (`../openapi.json`), the mirror's `firebase.json` hosting
      `public` → `apps/core-api/docs/dist`, `deploy-docs.yml` paths, and add `docs/` to the
      core-api App Hosting `ignore`. Delete the old mirror-root `docs/`.
- [ ] **Regenerate the API reference from the new lean schemas** (Stream 1) so the docs reflect
      the clean public contract — fixes the "kitchen-sink prompt payload" the reviewer flagged
      (it was the full owner view rendered as the example; now the public view is lean by design).
- [ ] (Phase 4) move the docs domain to an Antiphony domain.

## Stream 4 — Audit the Vox Pop web app (separate, downstream)

Do **after** Stream 1 stabilizes the contract — the schema redesign intentionally breaks current
Vox Pop views (acceptable; solo tester).

- [ ] Rework `apps/web` (inbox), `apps/public` (capture), `apps/embed` to consume the new lean
      `@antiphony/shared` views + the `viewer` state object.
- [ ] Move Vox-Pop enrichment consumption (sentiment, summary, social-video, CRM) to `@vox-pop/*`
      packages reading Vox Pop's own enrichment records.
- [ ] Replace owner-private data pulled from fat payloads with calls to the new authed `self`
      endpoints.
- [ ] Re-point any moderation UI at the label layer.

---

## Suggested order

1. **Resolve the strategic fork + domain** (unblocks NSID, attribution, DNS).
2. **Stream 1** (schemas/lexicons) — the foundation everything else reflects.
3. **Stream 2** dual-build + publish can run in parallel with Stream 1; repo-rename + reference
   deploy after.
4. **Stream 3** docs relocation can start anytime; *regenerate* after Stream 1.
5. **Stream 4** last — after the contract is stable.

## Reference

- `specs/antiphony.md` — carve-out/rename plan + phase status.
- `specs/antiphony-data-model.md` — the canonical model (lexicons, embeds, enrichment, sharing).
- `specs/data-separation.md` — the tier model this refines (§3 enrichment).
- `docs/4b-carveout-runbook.md` — private→public sync mechanics (don't break it).
- Merged: #674 (rename), #675 (shared publishable, gated), #676 (data-model spec). Open: #677
  (this roadmap).
