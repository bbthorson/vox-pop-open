import { OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { httpsUrl } from 'shared/types/records';
import { slugifyFilenamePart } from 'shared/utils';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { callAntiphonyJson } from '../../../lib/antiphony-client.js';
import { postIdFromUri, type AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import type { ComposedReplyView } from '../../../lib/composed-reply-view.js';
import { ReplyFilterQuerySchema, readInboxPage, toReplyFilterParams } from '../../../lib/reply-feed.js';
import { resolveReplierIdentities } from '../../../lib/reply-identity.js';
import { replierLabel, replyDownloadFilename, resolveReplyDownload } from '../../../lib/reply-download.js';
import { narrowUpstreamStatus } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * `GET /api/v1/exports/replies` — bulk export of a creator's reply audio.
 *
 * API-only by design (Brad, 2026-09-13; plan approved 2026-10-04). It returns a
 * paginated MANIFEST — one entry per reply, each with a ready-to-fetch download
 * link — and the caller fetches the files. That dissolves the hard part of a
 * bulk export rather than solving it: no zip, no fan-out of N transcodes inside
 * one request, no job runner, no new place for the work to live.
 *
 * Built from two pieces that already exist: the inbox fill loop
 * (`lib/reply-feed.ts`, the same set and cursor rules as `GET /replies/feed`)
 * and the single-reply download resolution (`lib/reply-download.ts`, so an
 * exported file and a one-off download are the same mp3 under the same name).
 *
 * Audio only, per the 2026-07-28 scope decision: no transcripts, notes or AI
 * fields, and no listener-CRM data. `exports/` leaves room for those later.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

/**
 * How many rendition probes run at once. Each is a HEAD that may make Antiphony
 * transcode on a cold cache, so a full page should not land as 50 simultaneous
 * transcodes.
 */
const PROBE_CONCURRENCY = 5;

const ExportDownloadSchema = z.object({
    /** A `/api/v1/media/{token}` URL (`mp3`), or the stored blob (`original`). */
    url: httpsUrl(),
    /** Unique within an export: the single-download name plus a short id. */
    filename: z.string(),
    format: z.enum(['mp3', 'original']),
    /** When `url` stops working (ISO 8601). For `original`, the playback signature's expiry; null if unsigned. */
    expiresAt: z.string().nullable(),
});

const ExportReplyItemSchema = z
    .object({
        postId: z.string(),
        promptId: z.string(),
        /** The prompt's title (or its text when untitled). Null if the prompt could not be read. */
        promptTitle: z.string().nullable(),
        createdAt: z.string(),
        durationMs: z.number().nullable(),
        /** Handle, display name, or `caller 1234` for phone repliers. Never a full number. */
        replier: z.string().nullable(),
        /** Null when the reply carries no audio. */
        download: ExportDownloadSchema.nullable(),
    })
    .openapi('ExportReplyItem');

const ExportRepliesResponseSchema = z.object({
    items: z.array(ExportReplyItemSchema),
    nextCursor: z.string().nullable(),
});

// The feed's filters, minus read-state (meaningless for an archive), and with
// status defaulting to `all`: an export that silently left out archived replies
// would look complete and not be.
const ExportQuerySchema = ReplyFilterQuerySchema.omit({ readStatus: true, status: true }).extend({
    status: z.enum(['live', 'archived', 'all']).default('all').openapi({
        description: 'Inbox status (default all — an export includes archived replies unless told otherwise)',
    }),
    limit: z.coerce.number().int().min(1).max(50).optional().openapi({ description: '1–50 (default 25)' }),
    cursor: z.string().optional().openapi({ description: 'Pagination cursor — `nextCursor` from the prior page' }),
});

const exportRepliesRoute = createAppRoute({
    method: 'get',
    path: '/replies',
    tags: ['Exports'],
    operationId: 'exportReplies',
    summary: "Export the audio of every reply to the viewer's prompts",
    description:
        "A paginated manifest of every reply to the viewer's prompts, newest first, each with a download link. " +
        'The caller fetches the files; nothing is zipped or queued.\n\n' +
        '**Fetch a page before asking for the next.** `mp3` links point at `/api/v1/media/{token}` and expire ' +
        'five minutes after the page is served (`download.expiresAt`). If one lapses, request the same cursor ' +
        'again for fresh links. `original` links are the stored blob, served when no mp3 rendition is available; ' +
        "a reply's is a signed playback URL that expires within the hour (also `download.expiresAt`).\n\n" +
        'Filenames follow the single download (`show-prompt-replier.mp3`) plus a short id, so no two files in an ' +
        'export collide. Accepts the feed filters `promptId` / `status` (default `all`) / `dateFrom` / `dateTo`.\n\n' +
        '**From a script:** make a key in Settings (or `POST /api/v1/users/me/api-keys`), exchange it at ' +
        '`POST /api/v1/auth/token`, and send the returned `accessToken` as a Bearer token.',
    // The one route that accepts `api` tokens (exchanged for a personal key at
    // `POST /auth/token`): scripts are who this route is for.
    middleware: [requireAuth({ audiences: ['creator', 'api'] }), rateLimit(RATE_LIMITS.export)] as const,
    request: { query: ExportQuerySchema },
    responses: {
        200: jsonResponse(ExportRepliesResponseSchema, 'One page of the export manifest'),
        400: errorResponse('Invalid query parameters'),
        401: errorResponse('Not authenticated'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

app.openapi(exportRepliesRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const query = c.req.valid('query');

    const page = await readInboxPage(c, uid, {
        limit: query.limit ?? 25,
        cursor: query.cursor,
        filters: toReplyFilterParams({ ...query, readStatus: 'all' }),
    });
    if (!page.ok) {
        return c.json(page.errorBody, narrowUpstreamStatus(page.status, [400, 401, 503] as const));
    }

    // Two batched reads for the filename parts the composed replies don't carry:
    // the viewer's own profile (the `show` part) and each distinct prompt's title.
    const promptIds = [...new Set(page.items.map(promptIdOf))];
    const [owners, promptTitles] = await Promise.all([
        resolveReplierIdentities([uid]),
        readPromptTitles(c, uid, promptIds),
    ]);
    const owner = owners.get(uid);

    const items = await mapInOrder(page.items, PROBE_CONCURRENCY, async (r) => {
        const postId = postIdFromUri(r.uri);
        const promptId = promptIdOf(r);
        const promptTitle = promptTitles.get(promptId) ?? null;
        const sourceUrl = r.embed?.url;

        let download = null;
        if (sourceUrl) {
            const filename = withDiscriminator(
                replyDownloadFilename({ owner, promptTitle: promptTitle ?? undefined, replier: r.author }),
                postId,
            );
            download = await resolveReplyDownload(c, { postId, uid, sourceUrl, filename });
        }

        return {
            postId,
            promptId,
            promptTitle,
            // Arrives as a raw ISO string at runtime despite the Date typing; see
            // the note in `matchesReplyFilters`.
            createdAt: new Date(r.record.createdAt).toISOString(),
            durationMs: r.embed?.durationMs ?? null,
            replier: replierLabel(r.author) ?? null,
            download,
        };
    });

    return c.json({ success: true as const, data: { items, nextCursor: page.nextCursor } }, 200);
});

/** The prompt a reply belongs to: its thread root. The inbox query guarantees one. */
function promptIdOf(r: ComposedReplyView): string {
    const rootUri = r.record.reply?.root?.uri;
    return rootUri ? postIdFromUri(rootUri) : postIdFromUri(r.uri);
}

/**
 * Titles for the prompts on this page, one read per DISTINCT prompt (a page of
 * 25 replies usually spans one or two). Antiphony has no batch get, so this is
 * the batch. A failed read degrades to an untitled filename rather than failing
 * the page: the audio is what the caller came for.
 */
async function readPromptTitles(c: Context, uid: string, promptIds: string[]): Promise<Map<string, string>> {
    const results = await Promise.all(
        promptIds.map(async (id) => {
            const res = await callAntiphonyJson<AntiphonyPostView>(c, 'GET', `/api/v1/posts/${encodeURIComponent(id)}`, {
                actingActor: uid,
            });
            const title = res.ok ? (res.data?.record.title ?? res.data?.record.text) : undefined;
            return [id, title] as const;
        }),
    );
    return new Map(results.filter((e): e is readonly [string, string] => !!e[1]));
}

/**
 * Make an export filename unique. The single-download name deliberately allows
 * collisions (the same person replying twice to one prompt) and leaves the
 * discriminator to a bulk caller — `buildAudioDownloadFilename`'s doc says so.
 * In a directory of files, a collision is an overwrite.
 */
function withDiscriminator(filename: string, postId: string): string {
    const dot = filename.lastIndexOf('.');
    const suffix = slugifyFilenamePart(postId).slice(-8) || 'reply';
    return `${filename.slice(0, dot)}-${suffix}${filename.slice(dot)}`;
}

/** `Promise.all` with a concurrency ceiling, results in input order. */
async function mapInOrder<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (next < items.length) {
            const i = next++;
            results[i] = await fn(items[i]!);
        }
    });
    await Promise.all(workers);
    return results;
}

export { app as exportsRoute };
