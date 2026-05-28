# Reply AI-Enrichment Split — staged migration plan

> **Status:** Migration complete (Stage 4b-ii landed). Stages 1–3 + 4a
> (backfill script) + 4b-i (reader migration) shipped via prior PRs; the
> final schema strip + dual-write → split-write conversion are in this
> stage's PR. After the PR deploys, run the migration script with
> `--strip-canonical` to clean residual canonical fields. The 15 paid-
> tier AI fields now live solely on `enrichments/replies/items/{id}`;
> only ingestion-time outputs (waveform peaks + audio duration) and the
> audio refs remain canonical.
>
> **Original context:** the data-separation backlog at
> `specs/data-separation.md` § 11 candidate #3 ("AI enrichments to
> namespace") was the largest of the outstanding migrations: 17
> post-canonical fields on `ReplyRecord`, of which 15 moved (see § 1 for
> the per-field call); ~22 reader sites, ~58 writer call-sites across
> `functions/`, plus migration tooling. A single-PR move was rejected as
> too risky; the four-stage plan below is what shipped.

## 1. What's actually on the canonical `ReplyRecord` today

From [packages/shared/types/records.ts](../packages/shared/types/records.ts)
(`ReplyRecordSchema`), the post-canonical fields that derive from
paid-tier or asynchronous processing:

| Field | Source / writer | Public? | Notes |
| :--- | :--- | :--- | :--- |
| `aiStatus` | `functions/src/triggers/replies.ts` | private | Job-tracking enum (`pending` / `complete` / `error` / `skipped_too_short`) |
| `aiError` | `functions/src/services/aiService.ts` | private | Free-text failure reason |
| `aiSummary` | aiService | private | Gemini-generated short summary |
| `aiLabels` | aiService | private | Gemini-generated topical labels |
| `transcription` | aiService | **public** | Shown on public reply detail / RSS / video subtitles |
| `sentiment` | aiService | private | `Positive` / `Negative` / `Neutral` |
| `engagementScore` | aiService | private | 1–10 numeric score |
| `energyLevel` | aiService | private | `High` / `Low` / `Neutral` |
| `enhancedAudioUrl` | `functions/src/services/voiceIsolationService.ts` | **public** | Voice-isolated audio (ElevenLabs, paid creator) — becomes the primary audio for downstream players |
| `enhancedStoragePath` | voiceIsolation | private | Storage path companion to `enhancedAudioUrl` |
| `waveformPeaks` | replies trigger (ffmpeg) | **public** | Pre-computed normalized 0–1 peaks for the audio visualizer |
| `audioDurationSec` | replies trigger (ffmpeg) | **public** | Duration shown in player UI |
| `socialVideoUrl` | `functions/src/callable/generateVideo.ts` | private | Paid-tier auto-generated social share video. The URL is creator-only; the *artifact* is what gets shared publicly when the creator posts it to social media. The reply detail page does not need to render it. |
| `socialVideoStoragePath` | generateVideo | private | Storage path companion |
| `socialVideoStatus` | generateVideo | private | Job state |
| `socialVideoError` | generateVideo | private | Failure reason |
| `socialVideoSourceAudio` | generateVideo | private | Cache-invalidation hint |

**Two clusters with different reasoning:**

- **Paid-tier / AI-derived output (15 fields):** all the `ai*`
  (transcription, summary, labels, sentiment, engagement, energy,
  status, error), `enhanced*` (voice isolation), and `socialVideo*`
  (social-share artifact + job state). Clear paid-tier-only output;
  the case for moving these to the enrichment namespace is the
  original argument from `data-separation.md` § 3 ("self-hosters
  running just core-api see clean records").
- **Audio-pipeline outputs (2 fields):** `waveformPeaks` +
  `audioDurationSec`. Open question — these are computed at ingestion
  by an ffmpeg step that doesn't require paid-tier services. A
  self-hoster running just core-api would *want* these on the canonical
  record (the player UI needs them everywhere). **Recommendation:**
  keep these on canonical; treat the ingestion ffmpeg pass as part of
  the core write path, not as an enrichment.

So **17 fields total in the table; 15 move; 2 stay canonical** (the
audio-metadata pair gets a comment-treatment in stage 1 explaining
why).

## 2. Public-view stripping — the trickiest part

Today `toReplyViewPublic` strips `listenerPhoneNumber` and `notes`. The
new strip rules need to be precise because some lifted-from-enrichment
fields ARE shown publicly:

```ts
// Pseudocode for the new toReplyViewPublic.
function toReplyViewPublic(view: ReplyView): ReplyViewPublic {
    const {
        listenerPhoneNumber, notes,
        // Strip the private cluster:
        aiSummary, aiLabels, sentiment, engagementScore, energyLevel,
        aiStatus, aiError,
        enhancedStoragePath,                    // storage path is private
        socialVideoUrl,                         // creator-only artifact URL
        socialVideoStatus, socialVideoError,    // job state is private
        socialVideoStoragePath,                 // storage path is private
        socialVideoSourceAudio,                 // cache hint is private
        ...publicReply
    } = view;
    return publicReply;
    // Public fields that stay: transcription, enhancedAudioUrl,
    // waveformPeaks, audioDurationSec.
    // (waveformPeaks + audioDurationSec are on canonical, not lifted —
    // listed here for completeness.)
}
```

Note that the strip list is *additive* on top of the existing
`listenerPhoneNumber` and `notes`. There's no need to re-derive the
view shape — `ReplyView` gets all 15 lifted fields as optional
top-level, and the public projection just removes the private ones.
Of the lifted 15, only `transcription` and `enhancedAudioUrl` survive
the public projection — everything else (including `socialVideoUrl`)
is creator-only.

## 3. The four stages

### Stage 1 — Additive schema + view lift (safe, additive)

**Goal:** the new shape exists; nothing reads or writes through it yet.

- `packages/shared/types/records.ts`: Extend
  `ReplyEnrichmentRecordSchema` with all 15 paid-tier fields as
  optional (matching their `ReplyRecord` shape). Keep the existing
  `notes` field.
- `packages/shared/types/views.ts`: Add the 7 missing fields
  (`enhanced*`, `socialVideo*`) to `ReplyViewSchema` as optional
  top-level — the 8 AI fields are already lifted there. Update
  `ReplyViewPublicSchema` and `toReplyViewPublic` per § 2.
- `packages/core/services/hydration.ts`: Widen the enrichment-fetch
  helper to pull the full `ReplyEnrichmentRecord` (not just `notes`)
  and apply enrichment-precedence in `hydrateReply` (enrichment value
  wins where present, falls back to canonical record).
- `packages/core/ports/replies-dependencies.ts`: No new methods —
  the existing `updateReplyEnrichment(id, updates)` already accepts a
  partial; the type widens automatically once the schema does.
- `apps/core-api/src/adapters/outbound/firebase/replies-dependencies.ts`:
  No code change required — `parseReplyEnrichmentDoc` uses
  `ReplyEnrichmentRecordSchema.safeParse`, so widening the schema
  automatically widens the parser.

(Note: pre-Phase-4a there was also a binding at
`apps/web/src/services/replies-dependencies.ts` to widen in lockstep.
That file is gone — apps/web is a pure HTTP client of core-api now.
Stage 1 is 5 files of code change, not 6.)

**No production behavior change.** Reading the lifted fields from a
ReplyView still works (returns `undefined` because nothing's writing
to the enrichment yet, except `notes`).

Estimate: ~10 files, +200/-50.

### Stage 2 — Writer redirection (functions/) with dual-write shim

**Goal:** new AI writes land in the enrichment namespace. Old readers
keep working because canonical also gets the write (dual-write).

- `functions/src/services/replyEnrichmentDualWrite.ts` **(new)**:
  shared helper that splits an update into canonical-vs-enrichment
  partials and issues both writes (parallel for normal calls,
  transaction-aware variant for `transcribeAndScore`'s aggregate path).
  Encapsulates the AI-enrichment field set so callers don't have to
  know which fields move and which stay canonical.
- `functions/src/triggers/replies.ts`: the `replies/{id}` onCreate
  trigger that kicks off AI processing. `transcribeAndScore` does the
  canonical writes (the AI services it calls are pure-compute and
  don't touch Firestore). Replace each canonical `.update(updates)`
  with `dualWriteReplyUpdate(replyId, updates)` (or the in-transaction
  variant for the aggregate-write block).
- `functions/src/callable/generateVideo.ts`: `generateSocialVideo`
  writes the `socialVideo*` fields. Same replacement pattern, but
  branched on `entityType === "reply"` — prompts use this same
  callable but don't have a reply enrichment doc, so the prompt branch
  keeps `docRef.update(...)`.
- Tests: `functions/src/services/replyEnrichmentDualWrite.test.ts`
  exercises `splitReplyUpdate`, `dualWriteReplyUpdate`, and the
  transaction-aware variant. Mocks `firebase-admin`'s `db` chain. The
  end-to-end behavior of the trigger / callable themselves isn't
  unit-tested today (existing `aiService.test.ts` covers only the pure
  compute service); verifying the dual-write end-to-end happens in
  the post-deploy smoke probe.

**Files the original spec listed that DON'T need changes:**

- `functions/src/services/aiService.ts` — pure compute, no Firestore
  writes; nothing to redirect.
- `functions/src/services/voiceIsolationService.ts` — same, pure
  compute. Returns `{enhancedStoragePath, enhancedAudioUrl}` to its
  caller (the trigger) which does the write.
- `functions/src/triggers/prompts.ts` — no `onPromptDeleted` cascade
  exists today. `onPromptUpdated` (archive cascade) only writes
  `status: "archived"` to replies, which isn't an enrichment field —
  no dual-write needed there either. If a prompt-deletion cascade is
  added later, it would need to delete the enrichment doc alongside
  the reply doc; out of scope for Stage 2.

After stage 2: writers are dual, readers still single (from canonical).
Safe to deploy because old behavior is preserved.

Estimate: ~4 files of code change (1 new helper + 2 writers + 1 test
file) + spec correction. Net diff ~+200/-30. Smaller than the original
"~12 files / +400/-100" estimate because the spec mischaracterized
where the canonical writes actually live (the AI services are pure
compute; only the trigger and callable touch Firestore).

### Stage 3 — Reader migration (apps/web + apps/mobile + packages/core)

**Goal:** every reader uses the lifted top-level fields. Canonical
reads of AI fields go to zero.

Files to change (from `grep .record.aiSummary etc.` survey):

- `apps/web/src/app/(public)/feeds/[handle]/rss/route.ts` —
  RSS includes transcripts as item descriptions.
- `apps/web/src/components/features/dashboard/ReplyInteractiveFeed.tsx`
- `apps/web/src/components/features/dashboard/ReplyListItem.tsx`
- `apps/web/src/components/features/dashboard/panels/ReplyDetailPanel.tsx`
- `apps/mobile/app/people/[id].tsx`
- `apps/mobile/app/replies/[id].tsx`
- `apps/mobile/src/components/ReplyListItem.tsx`
- `packages/core/services/replies.ts` — internal reads (e.g., for
  feed projection); update to use enrichment-aware field access.

Each change is a string replace: `reply.record.<field>` →
`reply.<field>`. The writer dual-write means both paths return the
same value during stage 3.

Estimate: ~8 files, +120/-120 (mostly mechanical renames).

### Stage 4 — Cleanup + canonical strip + migration script

**Goal:** canonical is clean. Only the enrichment doc carries AI state.

- `packages/shared/types/records.ts`: REMOVE the 15 paid-tier fields
  from `ReplyRecordSchema`. Add a Zod `.passthrough()` if needed for
  one release cycle so existing docs with the old fields parse, then
  remove the passthrough in the cleanup commit. (`notes` is already
  not on `ReplyRecordSchema` — see § "The `notes` special case" below.)
- `functions/src/**`: remove the dual-write — write only to the
  enrichment doc. Update the helper from stage 2 to be single-write.
- `scripts/migrate-reply-ai-fields-to-enrichments.ts`: idempotent
  migration script. For each canonical `replies/{id}` doc:
  1. Read the **16 fields** off canonical — the 15 paid-tier fields
     plus `notes` (see § "The `notes` special case" below for why
     notes joined the list during Stage 2).
  2. Write them to `enrichments/replies/items/{id}` (merge).
     - **For the 15 paid-tier fields**: vanilla `set(payload, {merge: true})`
       is fine. Canonical and enrichment values are identical during
       Stages 2–3 dual-write, so overwriting is a no-op.
     - **For `notes`**: write only if the enrichment doc does not
       exist at all. If the enrichment doc exists, its `notes` field
       (or lack thereof) is ground truth — it's either a user edit, a
       user clearing their notes, or a Stage 2–3 dual-write. Checking
       for the *field's* presence isn't enough: a user who cleared
       their notes would have an enrichment doc with `notes` absent,
       and a field-presence check would clobber that intentional
       deletion with the canonical orphan (`aiResult.summary`
       default). Doc-existence is the right granularity because
       pre-Stage-2 the enrichment doc was created lazily on first
       `updateReplyNotes` call; post-Stage-2 it's created on first
       `transcribeAndScore` write. Either way, "doc exists" means
       "something authoritative has touched this reply's notes."
  3. Strip them from canonical via `FieldValue.delete()`.
     - **For the 15 paid-tier fields**: necessary — readers stop using
       canonical in Stage 3, so the strip cleans up storage and
       enforces the new shape.
     - **For `notes`**: storage-cleanup only, not a correctness
       requirement. Canonical's `notes` is already invisible to the
       read path (canonical's `ReplyRecordSchema` doesn't declare it,
       so Zod strips on read). Including notes in the strip step keeps
       the canonical doc tidy and avoids confusion for anyone
       inspecting raw Firestore data.

  Use `.stream()` not `.get()` — the replies collection is the
  largest in the system. `--dry-run` mode required. Two-phase write
  per doc (enrichment first, then strip canonical) so partial
  failures are recoverable.

  **Critical:** the gitignore allow-list (`/scripts/*` ignored except
  for `!`-listed files) means the script needs an explicit allow-line
  in the repo root `.gitignore` before `git add -A` will pick it up.
  This bit PR #404 once already.

- `firestore.rules`: confirm the existing `enrichments/replies/**`
  rule block (added in PR #403) covers all the new fields. It
  probably already does — the rule is field-agnostic.

#### The `notes` special case

Discovered while implementing Stage 2 (PR #486). `notes` is **not** in
the spec's § 1 table of canonical-record AI fields — and intentionally
so, because `notes` was never declared on `ReplyRecordSchema`. But it
*was* being written to canonical by `transcribeAndScore`'s
`notes: aiResult.summary` default, then silently stripped by Zod on
every read. The hydrator only ever read `notes` from the enrichment
doc, so the default AI summary never reached the UI — users saw empty
notes until they manually edited.

Stage 2 (PR #486) added `notes` to the dual-write helper's
`AI_ENRICHMENT_FIELDS` set, which:

- Routes new `transcribeAndScore` writes into the enrichment doc too,
  so the AI-generated default summary is now visible from Stage 2
  onward.
- Preserves the user-edit path (`updateReplyNotes` API still writes
  to enrichment directly; `set` with `merge: true` and chronological
  ordering mean user edits override the default).

For Stage 4 this means two things:

1. The migration script must include `notes` in its field list, but
   only write it if the enrichment doc does not exist — user edits
   or deletions in enrichment must not be clobbered by canonical
   orphans (see the migration script's step 2 above for the
   doc-existence vs. field-presence reasoning).
2. The canonical strip is a tidiness pass for `notes`, not a
   correctness requirement (see step 3 above).

Estimate: ~6 files in code + 1 migration script, +150/-300.

**Migration timing:**

1. Merge stage 4 PR.
2. Wait for App Hosting + Cloud Functions deploys to complete.
3. Run the migration script in `--dry-run` mode against prod. Verify
   counts.
4. Run for real. Watch logs.
5. Refresh the dashboard; verify transcripts + sentiment + summaries
   still render.

**Don't run the migration before stage 4 deploys** — the new code is
what reads from enrichment-only. If you migrate first, the still-
deployed stage-3 code (which dual-reads through hydration but only
gets enrichment because canonical is stripped) might miss anything
that was caching the canonical shape.

## 4. Risk-mitigation notes

- **Voice isolation interplay.** `enhancedAudioUrl` is consumed by the
  audio player as the *replacement* audio when present. Stage 3
  must update the player to read the lifted field, not the canonical
  one. Easy to miss because the URL field is read indirectly through
  a "pick the best audio URL" helper.
- **RSS feed cache.** The RSS route projects transcripts into item
  descriptions. RSS readers cache. After stage 3 the projection
  source changes; existing cached items are fine, but a stage-3 bug
  could blank out descriptions on next-poll. Add an integration test
  that exercises the RSS route against a populated enrichment doc.
- **Social-video status polling.** The dashboard polls
  `socialVideoStatus` while generation is in flight. The lifted-view
  approach means the poll endpoint returns the lifted field, which
  reads through hydration — make sure the hydration cache doesn't
  hold stale status. The existing ReplyView hydration doesn't cache
  beyond a single request, so this is probably fine, but worth a
  test.
- **Mobile app version skew.** Older mobile builds may still read
  `reply.record.<field>`. Stage 4's removal of canonical fields will
  silently return undefined for those builds. The mobile app already
  tolerates undefined for these fields (the UI shows "Pending" or
  empty), so this should degrade gracefully. Worth verifying against
  the last-released mobile build before merging stage 4.

## 5. What's NOT being moved

- **`waveformPeaks` and `audioDurationSec`** stay on canonical. These
  are produced by a plain ffmpeg pass at ingestion, not an AI step.
  A self-hoster without AI would still want them on every reply for
  the audio player. Adding a comment to `ReplyRecordSchema` documenting
  this decision is part of stage 1.
- **`audioUrl` and `audio` (BlobRef)** stay on canonical. These are
  the canonical audio reference — moving them would break every
  reader that resolves audio for playback.
- **`socialVideoSourceAudio`** is the only `socialVideo*` field whose
  classification is fuzzy — it's a cache-invalidation hint, not paid-
  tier output per se. Moves with the cluster for cohesion (the
  invalidation logic stays adjacent to the URL it tracks).

## 6. Decision summary

- **Yes** to the move, in four stages.
- **No** to bundling into one PR — review burden too high, rollback
  risk too high.
- **No** to moving `waveformPeaks` and `audioDurationSec` — they belong
  on canonical.
- **Recommend ordering:** stage 1 → stage 2 → stage 3 → stage 4, with
  at least 24 hours between stage 2 (writer redirect) and stage 4
  (canonical strip) to let production deploys propagate.

This doc captures the design. **Implementation is queued for separate
sessions** — each stage is its own PR with its own test plan and
verification.
