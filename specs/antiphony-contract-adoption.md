---
status: draft
last_validated: 2026-09-05
---

# Adopting `@antiphony/shared` — retiring the forked protocol contract

> **Status:** Plan, not started. **Owner:** Brad.
> **Premise:** Vox Pop hand-maintains a copy of a contract that is published on
> npm, and the copy has drifted. Every claim below was verified against both
> trees on 2026-09-05; the verification commands are in § 7.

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
2. **`resolveAudioFields` comes with it**, closing § 1.1.

## 4. Compatibility — the risks that turned out not to be risks

Checked before planning, because each of these would have changed the approach:

- **zod dual-instance hazard: none.** Both repos are on `zod@^3.24.1`, and
  Antiphony's `tsup.config.ts` keeps zod `external` specifically so there is one
  module instance across the ESM/CJS boundary. A second zod instance is what
  breaks `.openapi()` extension and instanceof checks; that is designed against.
- **Subpath imports available.** Antiphony's `exports` map includes a
  `./types/*` wildcard, so `@antiphony/shared/types/audio`,
  `/types/blob` and `/types/processing` all resolve.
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

**Accept:** `npm ls @antiphony/shared` resolves one copy; typecheck clean.

### Phase 1 — `types/blob.ts` (9 importers)

The smallest fork and the one with no behavioural surface. Replace the body
with a re-export; delete the local schemas. This phase exists to prove the
wiring end-to-end on something that cannot break at runtime.

**Accept:** file is a re-export; full suite green; no call site changed.

### Phase 2 — `types/audio.ts` (8 importers)

Same move, bigger payload. Keep any Vox Pop-only additions in the local file
alongside the re-export, and **write down which they are** — anything left is
either a genuine app-layer extension or drift to be reported upstream.

**Accept:** the 12 duplicated schemas are gone from this repo; suite green.

### Phase 3 — collapse the adapter's third copy

Delete `AntiphonyPostViewSchema` from `antiphony-view-adapter.ts` and use the
published `AudioPostViewSchema`. Its own comment says it exists only because the
shared copy was stale; that reason is gone after phase 2.

**Accept:** `AntiphonyPostViewSchema` no longer exists; the adapter's tests pass
unchanged, which is the proof the published type matches the live wire.

### Phase 4 — adopt `types/processing.ts` (the correctness fix)

Import `resolveAudioFields` and use it wherever the BFF composes an embed view.
Add a test with a post carrying a processed variant, asserting URL, duration and
waveform resolve **together**.

**Accept:** a post with `denoise: ready` renders a scrubber aligned to the audio
actually served. This is the phase with a user-visible outcome.

### Phase 5 — a guardrail so it cannot recur

A test (this repo's idiom — see `packages/shared/types/features.test.ts`) that
fails if any `dev.antiphony.*` schema is redefined locally. The fork was never a
decision anybody made; it was a copy that nobody had a reason to delete. A
failing test is the reason.

**Accept:** re-adding a local `AudioEmbedSchema` fails CI.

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
