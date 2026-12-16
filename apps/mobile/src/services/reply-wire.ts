import { z } from 'zod';
import { httpsUrl } from '@vox-pop/shared/types/records';
import { isSignedPlaybackUrl } from '@vox-pop/shared/utils/playback-url';
import type { InboxRow } from '@/db';

/**
 * Mobile's mirror of the BFF's `ComposedReplyView` wire shape, plus the
 * wire → `inbox_cache` row mapping.
 *
 * **Why a mirror and not an import.** The canonical schema lives in
 * `apps/vox-pop-api/src/lib/composed-reply-view.ts`, a server module that pulls
 * in the BFF's Postgres-backed service bindings — unreachable from the app, and banned by the import
 * firewall (see `eslint.config.mjs`). apps/web faces the identical problem and
 * solves it the same way in `packages/bff-client/antiphony-view-adapter.ts`. This
 * is the third such mirror; drift between them is the risk, and
 * `wire.contract.test.ts` checks every mirror here against the BFF's committed
 * `openapi.json`, so a field renamed or retyped upstream fails CI.
 *
 * **Deliberately partial.** Only the fields mobile actually renders are
 * modelled. Zod strips unknown keys, so the owner-tier clusters we don't show
 * yet (aiLabels, aiStatus) are dropped rather than
 * carried — adding one here is all it takes to surface it later.
 *
 * **This module is pure** — no `op-sqlite`, no `react-native`, no `expo-*`.
 * That is load-bearing: `vitest.config.ts` can only reach pure modules, and it
 * names the reply cache as exactly the kind of logic worth covering. The
 * `InboxRow` import is `import type`, which is erased at compile time and so
 * does not drag the DB handle in at runtime.
 */

/**
 * Recover a post id from its `at://` URI — the id is the last path segment.
 *
 * A private copy, matching Antiphony's `postIdFromUri`, the BFF's, and
 * bff-client's. Mobile cannot import any of them (firewall + server-only modules),
 * so the honest options were a fourth copy or a shared leaf; the rule is one
 * line and has been stable across all three, so a copy wins over widening the
 * shared surface.
 */
export function postIdFromUri(uri: string): string {
    return uri.slice(uri.lastIndexOf('/') + 1);
}

/**
 * Normalize a BFF timestamp to epoch milliseconds.
 *
 * The server schema (`TimestampSchema`) transforms to a `Date`, but
 * `Date` does not survive JSON — by the time it reaches the device it is an ISO
 * string. Numbers are still accepted defensively; the server schema no
 * longer takes epoch input, so a number here would be a bug upstream. Unparseable input yields
 * `0` rather than `NaN`, so a malformed timestamp sorts to the bottom of the
 * feed instead of poisoning `ORDER BY created_at`.
 */
export function toEpochMs(value: string | number): number {
    const ms = typeof value === 'number' ? value : Date.parse(value);
    return Number.isFinite(ms) ? ms : 0;
}

/** Author cluster — the subset of `ProfileView` the inbox row needs. */
const ReplyAuthorSchema = z.object({
    id: z.string(),
    handle: z.string().nullable().optional(),
    displayName: z.string().nullable().optional(),
    avatarUrl: z.string().nullable().optional(),
});

/** Hydrated audio embed — `dev.antiphony.embed.audio#view`. */
const ReplyEmbedSchema = z.object({
    url: httpsUrl(),
    durationMs: z.number().int().min(0).optional(),
});

/**
 * The AI scores' wire enums, as the BFF's `ComposedReplyViewSchema` declares
 * them. Exported so `db/index.ts` can type the cache columns from the same
 * values rather than a second copy.
 */
export const ReplySentimentSchema = z.enum(['Positive', 'Negative', 'Neutral']);
export type ReplySentiment = z.infer<typeof ReplySentimentSchema>;
export const ReplyEnergyLevelSchema = z.enum(['High', 'Low', 'Neutral']);
export type ReplyEnergyLevel = z.infer<typeof ReplyEnergyLevelSchema>;

/** One item from `GET /api/v1/replies/feed`. */
export const ReplyWireSchema = z.object({
    uri: z.string(),
    cid: z.string(),
    authorId: z.string(),
    author: ReplyAuthorSchema,
    record: z.object({
        text: z.string().default(''),
        // `reply.root` is the prompt this voicemail answers. Absent would mean
        // a non-reply post reached the inbox feed, which the route's
        // `rootAuthor` query makes impossible — but the schema stays tolerant
        // rather than throwing away a whole page over one odd row.
        reply: z
            .object({
                root: z.object({ uri: z.string() }),
                parent: z.object({ uri: z.string() }),
            })
            .optional(),
        createdAt: z.union([z.string(), z.number()]),
    }),
    embed: ReplyEmbedSchema.optional(),
    transcription: z.string().optional(),
    isRead: z.boolean().default(false),
    status: z.enum(['live', 'archived']).default('live'),
    /** The prompt owner's private notes. Owner-tier, so absent for other viewers. */
    notes: z.string().optional(),
    aiSummary: z.string().optional(),
    /** Owner-tier AI scores. Absent until Clef has scored the reply. */
    sentiment: ReplySentimentSchema.optional(),
    energyLevel: ReplyEnergyLevelSchema.optional(),
    engagementScore: z.number().min(1).max(10).optional(),
});
export type ReplyWire = z.infer<typeof ReplyWireSchema>;

/**
 * What `GET /api/v1/replies/{id}/download` resolves to.
 *
 * The stored blob is webm/opus named after its content address, so the route
 * resolves an mp3 rendition and the name it should land under; `format` reports
 * which of the two came back. Modelled here (rather than as a bare interface at
 * the call site) so the response is validated at the boundary like every other
 * wire shape the app reads.
 */
export const ReplyDownloadSchema = z.object({
    url: httpsUrl(),
    filename: z.string(),
    format: z.enum(['mp3', 'original']),
});
export type ReplyDownload = z.infer<typeof ReplyDownloadSchema>;

/** The paginated `data` payload of the feed endpoint. */
export const ReplyFeedSchema = z.object({
    items: z.array(ReplyWireSchema),
    nextCursor: z.string().nullable().default(null),
});

/**
 * The `data` payload of `GET /api/v1/replies/search`.
 *
 * Not paginated, and that is the endpoint's shape rather than an omission
 * here: search is a bounded server-side scan of the most recent replies, so
 * there is no cursor to hand back. It echoes the `query` it matched on.
 */
export const ReplySearchSchema = z.object({
    items: z.array(ReplyWireSchema),
    query: z.string(),
});

/**
 * Project one composed reply onto an `inbox_cache` row.
 *
 * The mobile framing is that **a reply IS a voicemail** (spec § 2): the caller
 * was greeted by the owner's live prompt and their message landed as a reply
 * post on it. So `authorId` is the caller and `record.reply.root` is the prompt
 * that greeted them.
 *
 * `caller_label` prefers the hydrated display name, then the handle, and
 * otherwise stays null so the UI can fall back to the raw uid. Contact-name
 * resolution (matching `caller_uid` against the local contacts table) is a
 * later pass — it belongs to the people service, not this mapping.
 *
 * `updated_at` is stamped with local receive time because it drives the
 * per-field LWW reconciliation in `sync/engine.ts`, which compares against
 * other *local* writes.
 *
 * `status`, `is_unread` and `notes` are all locally writable — the device can
 * archive, mark unread, and annotate — so none of them is simply "whatever the
 * wire last said". `local_dirty` is nonetheless always null here: a row straight
 * off the wire carries no unconfirmed local write by definition.
 * `reconcileCachedRow` re-applies the flags, and the values they protect, from
 * the cached copy. See `inbox-cache.ts`.
 */
export function toInboxRow(wire: ReplyWire, now: number = Date.now()): InboxRow {
    return {
        id: postIdFromUri(wire.uri),
        prompt_id: wire.record.reply ? postIdFromUri(wire.record.reply.root.uri) : null,
        caller_uid: wire.authorId,
        caller_label: wire.author.displayName || wire.author.handle || null,
        audio_url: cacheableAudioUrl(wire.embed?.url),
        duration_ms: wire.embed?.durationMs ?? null,
        transcript: wire.transcription ?? null,
        summary: wire.aiSummary ?? null,
        sentiment: wire.sentiment ?? null,
        energy_level: wire.energyLevel ?? null,
        engagement_score: wire.engagementScore ?? null,
        is_unread: wire.isRead ? 0 : 1,
        status: wire.status,
        notes: wire.notes ?? null,
        local_dirty: null,
        created_at: toEpochMs(wire.record.createdAt),
        updated_at: now,
    };
}

/**
 * The audio URL as the cache may keep it. A reply's playback URL is signed and
 * expires within the hour (it lives in its prompt's private reply space), so it
 * is a credential, not an address, and never goes to disk: a row read back
 * tomorrow would carry a dead link. Null rather than stale. Nothing on the
 * device plays from this column yet; when something does, it should fetch the
 * reply for a fresh URL at play time.
 */
function cacheableAudioUrl(url: string | undefined): string | null {
    if (!url || isSignedPlaybackUrl(url)) return null;
    return url;
}

/** Project a whole feed page. */
export function toInboxRows(items: readonly ReplyWire[], now: number = Date.now()): InboxRow[] {
    return items.map((item) => toInboxRow(item, now));
}
