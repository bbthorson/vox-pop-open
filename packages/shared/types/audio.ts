import { z } from 'zod';
import {
    AudioEmbedViewSchema as AntiphonyAudioEmbedViewSchema,
    AudioPostViewSchema as AntiphonyAudioPostViewSchema,
} from '@antiphony/shared/types/audio';
import { httpsUrl } from './records';

/**
 * Antiphony's canonical audio-post contract (`dev.antiphony.*`) —
 * **re-exported from `@antiphony/shared`**, plus the two scheme-validation
 * tightenings documented below.
 *
 * This module used to be a hand-maintained copy of Antiphony's
 * `types/audio.ts`: 12 schemas duplicated, doc comments identical word for
 * word. The copy went stale twice (it dropped `embed.processing` entirely, so
 * Zod silently stripped stage state at the BFF's own boundary; and it kept
 * modelling a nested `author` that nothing has produced since #681), and the
 * second staleness is why a *third* copy of the post view got hand-written in
 * `packages/bff-client`. The contract is published; this now consumes it.
 *
 * It stays a Vox Pop module rather than the call sites importing
 * `@antiphony/shared/types/audio` directly for the reason given in
 * `types/blob.ts`: `shared/*` resolves through a tsconfig path alias to
 * source, `@antiphony/shared` through node_modules to built `dist/`. See
 * `specs/archive/antiphony-contract-adoption.md`.
 *
 * ## What is NOT upstream's, and why
 *
 * Two schemas below are `.extend()`ed rather than re-exported, both for the
 * same one-field reason — see `AudioEmbedViewSchema`. Everything else here is
 * upstream verbatim. **That list is the whole allowance**: an addition to it
 * is a new fork, and `types/audio.contract.test.ts` fails if the count grows.
 *
 * ## What used to be here and is gone
 *
 * `ProcessingStageStateSchema` / `ProcessingStateSchema` — a flat per-stage map
 * this repo maintained by hand and imported nowhere. Upstream's equivalent is
 * `ProcessingViewSchema` in its `types/processing`, and it already arrives
 * through `AudioEmbedView.processing`. Do not re-add a local copy; import from
 * `@antiphony/shared` if you ever need one by name. (Note the name collision if
 * you do: upstream's `ProcessingStateSchema` is the much larger *stored* state,
 * carrying the variant CID, duration and peaks. Only the stage map crosses the
 * wire — `toProcessingView` strips the rest — which is why the BFF cannot call
 * upstream's `resolveAudioVariant` and does not need to: Antiphony resolves
 * `url`/`durationMs`/`waveform` against the processed variant before serving
 * them. `types/audio.contract.test.ts` pins that they arrive as a set.)
 */

/**
 * The contract, whole — a named list rather than `export *`. That was forced
 * under tsup: it kept `@antiphony/shared` external, and esbuild could not
 * resolve a named import through a star re-export it was not allowed to look
 * inside (`api-codecs.ts` importing `AudioEmbedSchema` from here failed the ESM
 * build outright). tsdown's Rolldown does resolve it, so the list is now a
 * choice, kept because it makes every re-exported name greppable here.
 *
 * A named list is also the classic way a re-export quietly becomes a fork
 * again — the schema added upstream that nobody adds here. So the completeness
 * this list cannot enforce structurally is enforced by a test:
 * `types/audio.contract.test.ts` fails when anything `@antiphony/shared`
 * publishes stops being reachable from this module.
 *
 * `AudioEmbedViewSchema` and `AudioPostViewSchema` are deliberately absent —
 * they are declared below, narrowed.
 */
export {
    StrongRefSchema,
    type StrongRef,
    ReplyRefSchema,
    type ReplyRef,
    AudioEmbedSchema,
    type AudioEmbed,
    TranscriptSegmentSchema,
    type TranscriptSegment,
    TimedTranscriptSchema,
    type TimedTranscript,
    AssessmentSetRefSchema,
    type AssessmentSetRef,
    AssessmentOptionSchema,
    type AssessmentOption,
    AssessmentAnswerSchema,
    type AssessmentAnswer,
    AssessmentViewSchema,
    type AssessmentView,
    AudioPostRecordSchema,
    type AudioPostRecord,
    TranscriptEnrichmentRecordSchema,
    type TranscriptEnrichmentRecord,
    AssessmentEnrichmentRecordSchema,
    type AssessmentEnrichmentRecord,
    ActorProfileRecordSchema,
    type ActorProfileRecord,
    ViewerStateSchema,
    type ViewerState,
    PostRecordPublicSchema,
    type PostRecordPublic,
    PostListViewSchema,
    type PostListView,
    // 0.20.0: dev.antiphony.audio.getPosts, the batch read for hosted posts.
    MAX_POSTS_BATCH,
    GetPostsQuerySchema,
    type GetPostsQuery,
    PostsViewSchema,
    type PostsView,
    // 0.20.1: the prompt/reply discriminator, denormalized from `reply` presence.
    PostKindSchema,
    type PostKind,
    // NOTE: if you add a line here, you are catching up to an upstream release.
} from '@antiphony/shared/types/audio';

/**
 * `dev.antiphony.embed.audio#view` — upstream's hydrated embed, with `url`
 * narrowed to `httpsUrl()`.
 *
 * **Kept as belt and braces — upstream now does this too.** It used to be the
 * one Vox Pop-specific thing in this file: upstream typed the field as
 * `z.string().url()`, which is `new URL()` underneath and therefore accepts
 * `javascript:`, `data:` and `file:` — audit finding M7, the reason this repo
 * has an ESLint rule (`vox-pop/prefer-https-url`) banning bare `.url()` at all.
 * As of `@antiphony/shared@0.6.0` the contract applies the same restriction at
 * the source, with a helper whose rule is character-for-character ours
 * (`.string().trim().url()` anchored on `^https?://`), so this `.extend()` no
 * longer changes what parses.
 *
 * It stays anyway, for one reason: this value is not decorative. It reaches
 * `<audio src>` in three clients and `PromptView.record.audioUrl` in the
 * dashboard, and the scheme check belongs at the boundary where a relayed URL
 * ENTERS this repo regardless of what the sender promises. If the pin ever
 * moves backward, or upstream loosens the field, nothing downstream notices.
 * Delete it only as a deliberate decision to trust the contract, not as
 * tidying — and note that doing so would make this schema a plain re-export.
 *
 * Narrowing only ever rejects inputs upstream would have accepted, so every
 * URL Antiphony actually serves (a signed https R2 URL) still parses, and any
 * field upstream adds arrives here automatically.
 */
export const AudioEmbedViewSchema = AntiphonyAudioEmbedViewSchema.extend({
    url: httpsUrl(),
});
export type AudioEmbedView = z.infer<typeof AudioEmbedViewSchema>;

/**
 * `AudioPostView` — upstream's hydrated post view, carrying the tightened
 * embed above. Everything else, `authorId`/`authorDid` included, is upstream's.
 *
 * Note the flat author: Antiphony is headless, so a post view identifies its
 * author by opaque id and the app hydrates the profile. The copy this replaced
 * still modelled a nested `author` object, which is exactly the staleness that
 * made two downstream modules hand-write their own wire schema.
 */
export const AudioPostViewSchema = AntiphonyAudioPostViewSchema.extend({
    embed: AudioEmbedViewSchema.optional(),
});
export type AudioPostView = z.infer<typeof AudioPostViewSchema>;
