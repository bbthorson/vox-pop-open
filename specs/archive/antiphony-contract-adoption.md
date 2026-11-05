# Adopting `@antiphony/shared` — retiring the forked protocol contract

> **Status:** **Executed 2026-09-05** — phases 0–5 all shipped. **Archived
> 2026-11-05.** **Owner:** Brad.
>
> **This is a snapshot of the adoption at `@antiphony/shared` 0.5.0. It is not
> the current state.** The version numbers and `npm view` outputs below are from
> then. Today's pin is in `packages/shared/package.json`. What is still enforced
> is in `CLAUDE.md` § 1 ("Antiphony contract") and
> `packages/shared/types/audio.contract.test.ts`.
>
> **Premise:** Vox Pop hand-maintained a copy of a contract that is published on
> npm, and the copy had drifted. Every claim below was verified against both
> trees; the verification commands are in § 7. Two of them turned out to be
> wrong, and § 5 phase 4 records what replaced them — read that before acting on
> § 1.1.

## 1. The problem

`@antiphony/shared` is published (`0.5.0` on npm; versions `0.1.0`, `0.3.0`,
`0.4.0`, `0.5.0`). **Vox Pop imports it nowhere** — zero dependencies, zero
import sites. The only mentions in this repo are inside package *descriptions*.

Instead, `packages/shared/types/audio.ts` is a hand-maintained copy of
Antiphony's `types/audio.ts`: **12 schemas duplicated**, with doc comments
identical word-for-word. `types/blob.ts` is a second copy, already diverged (30
lines here, 25 there).

This is not a theoretical risk. The drift has produced two documented defects,
both recorded in this repo's own comments:

**A dropped field, silently.** From `types/audio.ts`:

> *"Antiphony has always returned this, but this schema didn't model it — and
> Zod strips unknown keys, so the BFF was silently discarding stage state at its
> own boundary. Nothing downstream could tell 'transcript not requested' from
> 'transcript still pending'."*

**A third copy, written to work around the second.** From
`packages/bff-client/antiphony-view-adapter.ts`:

> *"The `AudioPostView`/`PromptSummaryView` schemas in `@vox-pop/shared` still
> model the old nested-`author` shape (stale since #681) … So this module owns
> the REAL wire contract the BFF relays — `AntiphonyPostViewSchema` below."*

So the protocol is modeled in three places, and one of them exists **because**
another is wrong.

### 1.1 The correctness gap that is still open

> **Superseded on execution.** The gap described below is real in shape but
> **not reachable from this repo**, and the fix is not the one proposed. See
> § 5 phase 4 — Antiphony already resolves the three fields before serving
> them, and `resolveAudioVariant`'s inputs never cross the wire. Kept as
> written because the reasoning about *why* the three fields move together is
> the reasoning the shipped regression test encodes.

Antiphony has moved on structurally. It now ships `types/processing.ts` with
`PROCESSING_STAGES`, `toProcessingView`, and `resolveAudioFields`. That last
function exists for a specific reason, in its own words:

> *"Peaks are rendered ACROSS a duration and a duration describes a specific set
> of bytes, so serving a processed URL beside the original duration puts a
> scrubber out of alignment with the audio under it — the failure this function
> exists to prevent."*

Vox Pop has a flat `ProcessingStateSchema` and **no notion of variant
resolution at all**. The moment `denoise` or `trim` is enabled for a post,
this repo will pair a processed audio URL with the *original* duration and
waveform — precisely the misalignment Antiphony wrote code to avoid, in the
client that cannot see that code.

This is the one item here that is a live bug rather than a maintenance tax, and
it is why § 5 phase 4 is not optional.

## 2. What is actually forked (and what is not)

The fork surface is far narrower than the shared package's size suggests. Only
two modules are copies:

| Module | Importers | Verdict |
|---|---:|---|
| `types/audio.ts` | 8 | **Fork.** 12 schemas duplicated from Antiphony. |
| `types/blob.ts` | 9 | **Fork.** Already diverged. |
| `types/records.ts` | 41 | **Not a fork.** 726 lines of Vox Pop app records — connectors, orgs, screening, enrichment. Antiphony's is 52 lines and holds one timestamp schema. |
| `types/views.ts` | 76 | **App-layer.** Antiphony defines no profile type at all — identity is app-layer there by design. |
| `types/replies.ts`, `people.ts`, `features.ts`, `settings.ts`, `voicemail.ts`, `channels.ts`, `prompt-share.ts`, `envelope.ts`, `api-codecs.ts` | — | **App-layer.** Vox Pop's own; no counterpart upstream. |

**The migration touches 17 import sites across two modules**, not the 200+ the
shared package's total footprint might imply. That is the single most important
fact for sizing this.

## 3. Why adoption actually fixes things

Two facts make this more than tidying:

1. **Antiphony's published `AudioPostViewSchema` already carries flat
   `authorId`/`authorDid`** — exactly the deployed wire shape, and exactly what
   `antiphony-view-adapter.ts` hand-wrote `AntiphonyPostViewSchema` to describe.
   Adopting the published type **deletes the third copy outright.** This is
   verified, not hoped for.
2. ~~**`resolveAudioFields` comes with it**, closing § 1.1.~~ It does not, and
   it does not need to — see § 5 phase 4. (The function is also named
   `resolveAudioVariant`; `resolveAudioFields` appears nowhere in either tree.)

## 4. Compatibility — the risks that turned out not to be risks

Checked before planning, because each of these would have changed the approach:

- **zod dual-instance hazard: none.** Both repos are on `zod@^3.24.1`, and
  Antiphony's `tsup.config.ts` keeps zod `external` specifically so there is one
  module instance across the ESM/CJS boundary. A second zod instance is what
  breaks `.openapi()` extension and instanceof checks; that is designed against.
- **Subpath imports available** — *for two of the three.* Antiphony's `exports`
  map includes a `./types/*` wildcard, and `@antiphony/shared/types/audio` and
  `/types/blob` resolve. **`/types/processing` did not**, and the wildcard is
  why nobody noticed: the manifest advertised a subpath the build never emitted,
  because `types/processing.ts` was missing from tsup's `entry` array and tsup
  only emits dist files for entries. It was reachable only through the root
  `index`. Fixed upstream in the same round (antiphony `b548520`), with a
  packaging test that fails when a module `index.ts` re-exports has no entry.
- **Timestamps are compatible.** Vox Pop's `TimestampSchema` is Antiphony's
  `FirestoreTimestampSchema` renamed — the implementations are identical
  line-for-line. Only the name diverged, and the rename was deliberate (see the
  comment on it; the old name leaked a vendor into layers with no Firestore
  dependency).

One genuine constraint remains: **every app resolves `shared/*` through a
tsconfig path alias to source** (`apps/embed`, `apps/mobile`, `apps/public`,
`apps/telephony`, `apps/vox-pop-api` all declare it). `@antiphony/shared`
resolves through `node_modules` to built `dist/` instead. That difference is
what § 5 is shaped around.

## 5. The plan

The shape that makes this cheap: **`packages/shared/types/audio.ts` becomes a
re-export of the upstream module** rather than every call site changing. All 17
importers keep saying `from 'shared/types/audio'` and get the real contract.
One file changes per phase; the fork dies without a rename storm.

### Phase 0 — take the dependency

Add `@antiphony/shared` to `packages/shared` (and to `apps/mobile`, which has
its own resolution rules). Pin exactly, not a caret: this is a contract, and an
unattended minor bump is the thing that caused the drift being fixed.

**Accept:** ✅ `npm ls @antiphony/shared` resolves one deduped copy (0.5.0, pinned exactly); typecheck clean.

### Phase 1 — `types/blob.ts` (9 importers)

The smallest fork and the one with no behavioural surface. Replace the body
with a re-export; delete the local schemas. This phase exists to prove the
wiring end-to-end on something that cannot break at runtime.

**Accept:** ✅ file is a re-export; full suite green; none of the 9 call sites changed.

### Phase 2 — `types/audio.ts` (8 importers)

Same move, bigger payload. Keep any Vox Pop-only additions in the local file
alongside the re-export, and **write down which they are** — anything left is
either a genuine app-layer extension or drift to be reported upstream.

**Accept:** ✅ the 12 duplicated schemas are gone; suite green; no call site
changed. **The Vox Pop-only list, written down as the phase asks:**
`AudioEmbedViewSchema` and `AudioPostViewSchema` are `.extend()`ed rather than
re-exported, both for one field — upstream types `AudioEmbedView.url` as
`z.string().url()`, which is `new URL()` and so accepts `javascript:`, `data:`
and `file:`. That is audit finding M7, the reason this repo bans bare `.url()`
with its own ESLint rule, and the value reaches `<audio src>` in three clients.
So `url` keeps `httpsUrl()` and the post view keeps the tightened embed. It is a
narrowing, not a divergence: it only ever rejects what upstream would have
accepted. **This is drift to report upstream, not an app-layer extension** —
Antiphony's own view schema has the same hole.

Two schemas were dropped rather than re-exported: `ProcessingStageStateSchema`
and `ProcessingStateSchema`, a flat stage map this repo maintained by hand and
imported nowhere. Upstream's `ProcessingViewSchema` is the equivalent and already
arrives via `AudioEmbedView.processing`.

One thing the phase assumed that did not hold: the re-export is a **named list**,
not `export *`. tsup kept `@antiphony/shared` external, and esbuild could not
resolve a named import through a star re-export it may not look inside —
`records.ts` importing `BlobRefSchema` failed the ESM build outright. (Since
2026-10-21 `packages/shared` builds with tsdown, whose Rolldown does resolve it;
the named list and its guard stayed.) A named list
is also the classic way a re-export drifts back into a fork, so phase 5's
guardrail asserts the list stays complete.

### Phase 3 — collapse the adapter's third copy

Delete `AntiphonyPostViewSchema` from `antiphony-view-adapter.ts` and use the
published `AudioPostViewSchema`. Its own comment says it exists only because the
shared copy was stale; that reason is gone after phase 2.

**Accept:** ✅ and the scope was one copy larger than the plan knew: the BFF had
its own `AntiphonyPostViewSchema` in `apps/vox-pop-api/src/lib/antiphony-post-view.ts`
as well, so the post view was modelled **four** times, not three. bff-client's is
deleted outright; the BFF's is now `AudioPostViewSchema.extend(...)`, where the
extend does one thing — swap the three sub-schemas for their registered (named)
OpenAPI variants so each renders as a `$ref`. The adapter's tests pass unchanged,
which is the proof the published type matches the live wire, and the emitted
OpenAPI document is unchanged (same eight properties, same `$ref`s, same
`allOf`).

### Phase 4 — processed-variant alignment (**executed differently — read this**)

*As planned:* import `resolveAudioFields` and call it wherever the BFF composes
an embed view.

*What execution found:* **the BFF cannot call it, and does not need to.** Two
facts, both checked in the Antiphony tree rather than inferred:

1. **Antiphony already resolves.** `AudioPostService.hydrate` calls
   `resolveAudioVariant` itself and serves `url`, `durationMs` and `waveform`
   already resolved against the processed variant. Its own comment on the call
   says so: *"Playback, duration and peaks resolve TOGETHER against the processed
   variant once one exists … Resolving them separately here is what used to leave
   a processed URL beside the original duration."*
2. **Its inputs never cross the wire.** `resolveAudioVariant` takes a
   `ProcessingState` — `processedBlobCid`, `processedDurationMs`,
   `waveformPeaks`. `toProcessingView` projects stage statuses only and strips
   every one of those before serialization, deliberately (they are marked
   *internal* on the schema). A client receives the stage map and nothing else,
   so it has no inputs to resolve from.

So § 1.1's "Vox Pop will pair a processed URL with the original duration" does
not happen: there is only ever one embed, carrying one already-resolved set. The
misalignment it describes is real, and Antiphony wrote code against it — on the
side that holds the data.

*What Vox Pop actually owns* is not re-separating them afterwards, and there is
exactly one place that could: `packages/bff-client/antiphony-view-adapter.ts`,
where `url` becomes `record.audioUrl`, `waveform` becomes `record.waveformPeaks`
and `durationMs` becomes `duration` / `record.audioDurationSec`. Sourcing any one
of those from somewhere else — a duration cached at upload time, say — is what
would put a scrubber out of alignment. So phase 4 shipped as the **regression
test** that pins them to one embed (`describe('processed audio variants stay
aligned')`), plus the upstream packaging fix that makes
`@antiphony/shared/types/processing` importable at all for whoever needs it next.

**Accept:** ✅ a post with `denoise: ready` and `trim: ready` maps a 9500 ms
trimmed duration and the recomputed peaks alongside the processed URL — never the
pre-processing 12000 ms take. Verified by test, not by inspection.

**If this ever does become Vox Pop's problem**, the trigger is narrow and worth
naming: Antiphony would have to start serving unresolved canonical fields plus
the variant state, i.e. put the internal fields on `ProcessingView`. Nothing
suggests it will — the projection is deliberate — but that, not a `denoise`
opt-in, is the change that would make `resolveAudioVariant` a client concern.

### Phase 5 — a guardrail so it cannot recur

A test (this repo's idiom — see `packages/shared/types/features.test.ts`) that
fails if any `dev.antiphony.*` schema is redefined locally. The fork was never a
decision anybody made; it was a copy that nobody had a reason to delete. A
failing test is the reason.

**Accept:** ✅ `packages/shared/types/audio.contract.test.ts`. Three properties,
each verified to fail when broken: the two modules declare nothing beyond the
named `ALLOWED_LOCAL_SCHEMAS` allowance; nothing under `apps/` or `packages/`
writes `z.literal('dev.antiphony.…')` outside a short allowlist (so re-adding a
local `AudioEmbedSchema` fails CI **even renamed**, since it keys off the lexicon
literal rather than the symbol); and nothing `@antiphony/shared` publishes is
unreachable from `shared/types/*`, which is what keeps the named re-export list
honest as upstream grows.

## 6. Version skew, honestly

Adoption trades a drift problem for a coordination problem. Two things keep it
small:

- **One tier talks to Antiphony.** `apps/vox-pop-api` is the only thing that
  calls `api.antiphony.dev`; the clients are HTTP consumers of the BFF. So a
  contract bump has one integration point, not four.
- **Both repos are ours.** The failure mode this most resembles —
  `specs/plan-d-repo-split.md`'s anti-goal, *"don't split a contract package out
  from under a moving contract"* — is about splitting. This is the reverse:
  re-joining a contract that already split and is already versioned.

The real cost is that a schema change now needs an Antiphony release before Vox
Pop can consume it. That is the cost of the contract being real, and it is
strictly better than the current arrangement, where the two disagree and only
production finds out.

## 7. Verification

Every number above is reproducible:

```bash
npm view @antiphony/shared versions            # 0.1.0, 0.3.0, 0.4.0, 0.5.0
grep -rn "@antiphony" --include=package.json . # descriptions only — no dependency
grep -rl "types/audio'" apps packages          # 8 importers
grep -rl "types/blob'"  apps packages          # 9 importers
```

Schema-level diff of the two `types/audio.ts` files: 12 schemas in common,
0 unique to Antiphony, 2 unique here (`ProcessingStageStateSchema`,
`ProcessingStateSchema` — the flat model § 1.1 is about).

## 8. Sequencing against other work

**Ahead of the `@antiphony/capture-kit` cutover in `brand-ui`.** That swap
improves working code; this closes a correctness gap that widens with every
Antiphony release. They are independent — capture-kit is browser primitives with
no protocol knowledge, and its ESLint config bans importing `@antiphony/shared`
precisely so the two never entangle.
