import { promptAnalyticsFromWire } from '@vox-pop/shared/types/prompt-performance';
import type { PromptView } from '@vox-pop/shared/types/views';
import { newestLivePrompt } from '@vox-pop/shared/types/voicemail';
import { z } from 'zod';
import { postIdFromUri, toEpochMs } from './reply-wire';

/**
 * Mobile's mirror of the BFF's `AntiphonyPromptSummary` wire shape
 * (`apps/vox-pop-api/src/lib/antiphony-post-view.ts`).
 *
 * Same mirror-don't-import reasoning as `reply-wire.ts`, and the same purity
 * constraint — no `op-sqlite`, no `react-native` — so vitest can reach it.
 *
 * **Prompts are not cached in SQLite.** There is no `prompts` table: unlike
 * voicemail, a prompt is not something you need to read on a train, and adding
 * a table means adding a migration plus a second reconciliation to
 * `sync/engine.ts`. React Query's in-memory cache covers the realistic case
 * (backgrounding the app) on its own. Revisit if prompt editing ever goes
 * offline-capable.
 */

/**
 * Where Antiphony's transcribe stage stands for one recording
 * (`embed.processing.transcribe`). Absent means it was never asked for — true
 * of every prompt recorded before 2026-11-07, when `POST /prompts` started
 * requesting a transcript for each new one.
 */
export const TranscriptStatusSchema = z.enum(['pending', 'ready', 'failed', 'skipped']);
export type TranscriptStatus = z.infer<typeof TranscriptStatusSchema>;

/** One item from `GET /api/v1/prompts`. */
export const PromptWireSchema = z.object({
    uri: z.string(),
    cid: z.string(),
    authorId: z.string(),
    record: z.object({
        text: z.string().default(''),
        title: z.string().optional(),
        createdAt: z.union([z.string(), z.number()]),
    }),
    embed: z
        .object({
            url: z.string(),
            durationMs: z.number().int().min(0).optional(),
            processing: z.object({ transcribe: TranscriptStatusSchema.optional() }).optional(),
        })
        .optional(),
    replyCount: z.number().int().min(0).default(0),
    lastReplyAt: z.union([z.string(), z.number()]).nullable().optional(),
    /** App-layer lifecycle, never a protocol field — archiving leaves the
     *  Antiphony record untouched (see the BFF's `prompt-app-state.ts`). */
    status: z.enum(['live', 'archived']).default('live'),
    /** Reach counters — absent means "never observed", NOT zero. Advisory only. */
    views: z.number().int().min(0).optional(),
    listens: z.number().int().min(0).optional(),
    /** Author-only AI rollup; see the BFF's `PromptEngagementSchema`. */
    engagement: z
        .object({
            avgEngagementScore: z.number().nullable(),
            sentimentBreakdown: z.object({
                positive: z.number().int().min(0),
                neutral: z.number().int().min(0),
                negative: z.number().int().min(0),
            }),
            scored: z.number().int().min(0),
            pending: z.number().int().min(0),
            gated: z.number().int().min(0),
        })
        .optional(),
});
export type PromptWire = z.infer<typeof PromptWireSchema>;

/** The paginated `data` payload of the prompts list endpoint. */
export const PromptListSchema = z.object({
    items: z.array(PromptWireSchema),
    nextCursor: z.string().nullable().default(null),
});
export type PromptList = z.infer<typeof PromptListSchema>;

/**
 * The flattened shape the prompt screens render.
 *
 * Kept separate from the wire type so the UI never reaches through
 * `record.` / `embed?.` chains, and so the `at://` URI is resolved to an id
 * exactly once, here.
 */
export interface PromptItem {
    id: string;
    uri: string;
    title: string;
    audioUrl: string | null;
    durationMs: number | null;
    replyCount: number;
    status: 'live' | 'archived';
    createdAt: number;
    lastReplyAt: number | null;
    /** The transcribe stage, or null when it was never requested. */
    transcriptStatus: TranscriptStatus | null;
    /**
     * Same shape as web's `PromptView['analytics']`, so the shared helpers in
     * `@vox-pop/shared/types/prompt-performance` (`summarizeReach`,
     * `engagementState`) take a `PromptItem` as-is.
     */
    analytics?: PromptView['analytics'];
}

/**
 * Project one prompt onto its render shape.
 *
 * `title` falls back through the record's `title`, then its `text`, then a
 * placeholder — an audio prompt legitimately carries neither, since the
 * question is in the recording.
 */
export function toPromptItem(wire: PromptWire): PromptItem {
    return {
        id: postIdFromUri(wire.uri),
        uri: wire.uri,
        title: wire.record.title?.trim() || wire.record.text?.trim() || 'Untitled prompt',
        audioUrl: wire.embed?.url ?? null,
        durationMs: wire.embed?.durationMs ?? null,
        replyCount: wire.replyCount,
        status: wire.status,
        createdAt: toEpochMs(wire.record.createdAt),
        lastReplyAt: wire.lastReplyAt != null ? toEpochMs(wire.lastReplyAt) : null,
        transcriptStatus: wire.embed?.processing?.transcribe ?? null,
        analytics: promptAnalyticsFromWire(wire),
    };
}

/** Project a whole page. */
export function toPromptItems(items: readonly PromptWire[]): PromptItem[] {
    return items.map(toPromptItem);
}

/**
 * The newest live prompt, if there is one.
 *
 * **This is a fallback, not "the greeting".** What a caller actually reaches is
 * `resolveVoicemailTarget` in `voicemail-wire.ts`: the pinned `defaultPromptId`
 * first, with this as the answer only when nothing is pinned. The distinction
 * used to be academic, because a free account was to hold one live prompt at a
 * time — a cap that was never built and is probably being replaced by a paid
 * number for voicemail (`docs/feature-gates.md`, 2026-08-09). With several live
 * prompts in play, naming this one "the greeting" would be wrong.
 *
 * Delegates to `@vox-pop/shared` because voicemail's fallback resolution asks
 * this same question, and web now asks it too — one implementation, or the
 * greeting the picker reports and the greeting telephony plays drift apart.
 */
export function findLivePrompt(items: readonly PromptItem[]): PromptItem | null {
    return newestLivePrompt(items);
}

/**
 * What the prompt detail screen offers for captions.
 *
 * Captions are the transcript the public prompt page shows while the question
 * plays (`capture.prompt-captions`). A prompt recorded before transcription was
 * requested at creation has none until its author asks, which is what
 * `POST /prompts/{postId}/transcribe` is for — apps/web offers it as "Add
 * captions" inside the share video dialog.
 *
 * - `none`    — no audio, so nothing to caption; show nothing.
 * - `ready`   — captioned already.
 * - `pending` — being made; the screen polls until it settles.
 * - `offer`   — never asked for, or a previous try failed or was skipped.
 *   Asking again is safe: the route is idempotent.
 */
export type CaptionsState = 'none' | 'ready' | 'pending' | 'offer';

export function captionsState(prompt: Pick<PromptItem, 'audioUrl' | 'transcriptStatus'>): CaptionsState {
    if (prompt.audioUrl == null) return 'none';
    if (prompt.transcriptStatus === 'ready') return 'ready';
    if (prompt.transcriptStatus === 'pending') return 'pending';
    return 'offer';
}

/** The `data` payload of `POST /api/v1/prompts/{postId}/transcribe`. */
export const TranscribeResponseSchema = z.object({
    transcriptStatus: TranscriptStatusSchema,
});
