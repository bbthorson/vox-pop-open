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
import { errorEnvelope, narrowUpstreamStatus } from '../../../lib/error-envelope.js';
import type { ErrorCode } from '../../../lib/error-codes.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, errorExample, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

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
    /** A `/api/v1/media/{token}` URL, for both formats. `original` streams the stored upload. */
    url: httpsUrl(),
    /** Unique within an export: the single-download name plus a short id. */
    filename: z.string(),
    format: z.enum(['mp3', 'original']),
    /** When `url` stops working (ISO 8601): five minutes after the page was served, for both formats. */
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
        '**Fetch a page before asking for the next.** Every link points at `/api/v1/media/{token}` and expires ' +
        'five minutes after the page is served (`download.expiresAt`). If one lapses, request the same cursor ' +
        "again for fresh links. `format: 'original'` links stream the stored upload, served when no mp3 " +
        'rendition is available.\n\n' +
        'Filenames follow the single download (`show-prompt-replier.mp3`) plus a short id, so no two files in an ' +
        "export collide. An `original` keeps the name and takes its real extension, usually `.webm`. " +
        'Accepts the feed filters `promptId` / `status` (default `all`) / `dateFrom` / `dateTo`.\n\n' +
        '**From a script:** make a key in Settings (or `POST /api/v1/users/me/api-keys`), exchange it at ' +
        '`POST /api/v1/auth/token`, and send the returned `accessToken` as a Bearer token.',
    'x-voxpop-public-description':
        "A paginated manifest of every reply to your prompts, newest first, each with a download link. Your " +
        'script fetches the files; nothing is zipped or queued on our side.\n\n' +
        '**Fetch a page before asking for the next.** Every link expires five minutes after the page is served ' +
        '(`download.expiresAt`). If one lapses, request the same `cursor` again for fresh links. When no mp3 is ' +
        "available the item has `format: 'original'` and its link is to the original upload instead.\n\n" +
        'Filenames are unique within an export (`show-prompt-replier-<id>.mp3`), so files can be saved side by ' +
        "side without overwriting each other. An `original` takes its real extension instead, usually `.webm`. " +
        'Filter with `promptId`, `status` (default `all`, which includes ' +
        'archived replies), `dateFrom` and `dateTo`.\n\n' +
        'Authenticate with the `accessToken` from `POST /api/v1/auth/token` as a Bearer token.',
    // The handler's own codes; auth, rate-limit and server-error codes are
    // added from the middleware by `createAppRoute`.
    'x-voxpop-error-codes': ['validation_failed', 'service_unavailable'],
    // The one route that accepts `api` tokens (exchanged for a personal key at
    // `POST /auth/token`): scripts are who this route is for.
    middleware: [requireAuth({ audiences: ['creator', 'api'] }), rateLimit(RATE_LIMITS.export)] as const,
    request: { query: ExportQuerySchema },
    responses: {
        200: jsonResponse(ExportRepliesResponseSchema, 'One page of the export manifest', {
            example: {
                success: true,
                data: {
                    items: [
                        {
                            postId: '3l6zq2mxk4s2a',
                            promptId: '3l6yhw7b2fk2c',
                            promptTitle: 'What should we cover next season?',
                            createdAt: '2026-10-15T18:42:07.000Z',
                            durationMs: 41250,
                            replier: '@listener.bsky.social',
                            download: {
                                url: 'https://api.voxpop.audio/api/v1/media/eyJ0eXAiOiJtZWRpYSJ9.c2lnbmF0dXJl',
                                filename: 'my-show-what-should-we-cover-next-season-listener-mxk4s2a.mp3',
                                format: 'mp3',
                                expiresAt: '2026-10-16T12:05:00.000Z',
                            },
                        },
                    ],
                    nextCursor: '3l6zq2mxk4s2a',
                },
            },
        }),
        400: errorResponse('Invalid query parameters', {
            example: errorExample('validation_failed', 'Invalid query parameters'),
        }),
        401: errorResponse('Not authenticated', {
            example: errorExample('unauthenticated', 'Invalid or expired session'),
        }),
        502: errorResponse('A service this export depends on failed', {
            example: errorExample('service_unavailable', 'Could not read replies. Try again shortly.'),
        }),
        503: errorResponse('A service this export depends on is not available'),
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
        return c.json(...upstreamFailure(c, page.status));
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

/**
 * Answer a failed inbox read in this route's own terms. The upstream's error
 * body is not relayed: its message and code are written for us, not for a
 * script, and a public operation may only return codes it declares
 * (`lib/error-codes.ts`). The status is kept where it is one this route
 * documents.
 */
function upstreamFailure(c: Context, upstreamStatus: number) {
    const status = narrowUpstreamStatus(upstreamStatus, [400, 401, 503] as const);
    const [message, code]: [string, ErrorCode] =
        status === 400
            ? ['Invalid cursor or filter', 'validation_failed']
            : status === 401
              ? ['Invalid or expired session', 'unauthenticated']
              : ['Could not read replies. Try again shortly.', 'service_unavailable'];
    return [errorEnvelope(c, message, { code }), status] as const;
}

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
    const results = Array.from<R>({ length: items.length });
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
