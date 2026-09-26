import type { Context } from 'hono';
import { logger } from './logger.js';
import { postIdFromUri } from './antiphony-post-view.js';

/**
 * Local-dev in-memory fake for the Antiphony platform.
 *
 * Post-Stream-4-E2 the canonical prompt/reply store is the standalone Antiphony
 * service (`api.antiphony.dev`), which `npm run dev:stack` neither runs nor
 * points at — so every `/api/v1/prompts/*` and `/api/v1/replies/*` read used to
 * 503 "Antiphony client not configured", booting a dashboard that couldn't read
 * its own data (tech-debt #10, archived to
 * `docs/archive/tech-debt-resolved-2026H1.md`). This module stands in for that
 * upstream so the local stack renders coherent prompt/reply data with no
 * external dependency.
 *
 * **Gated ENTIRELY by `VOXPOP_ANTIPHONY_STUB=true`** (set by `dev:stack`). When
 * the flag is unset — every deployed environment — this file is inert and the
 * real HTTP client runs untouched. It is wired in at the one funnel every
 * upstream call passes through (`fetchUpstream` in `antiphony-client.ts`).
 *
 * The fixture below is deliberately keyed to `apps/vox-pop-api/scripts/seed-dev.ts`:
 * the same post ids (`seed-prompt-*`, `seed-reply-*`) and author uids
 * (`dev-test-user-001`, `seed-user-jane`). That alignment is load-bearing —
 * composition reads the replier identity from the `users` row and the
 * transcript from the reply enrichment, both of which the seed writes for
 * exactly these ids. Change one side, change the other.
 */

export function antiphonyStubEnabled(): boolean {
    return process.env.VOXPOP_ANTIPHONY_STUB === 'true';
}

/**
 * Reused across every audio embed. Shaped like a real `AudioEmbedView.url` —
 * Antiphony's audio proxy naming a content-addressed blob — so the BFF's
 * prompt-audio route (`GET /prompts/{postId}/audio`) resolves it the same way it
 * resolves production records, and `stubAudioBytes` below answers the fetch.
 * The host is `.invalid` (RFC 6761) on purpose: the BFF discards it and dials
 * its own configured base, and anything else that tries it — the browser's
 * player, the reply-download rendition probe — fails fast on DNS instead of
 * reaching a real Antiphony from a dev machine. Local playback of it fails
 * exactly as the old placeholder (a `demo-` Firebase Storage object) did.
 */
const SEED_AUDIO_URL = 'https://antiphony.invalid/api/v1/audio?url=blobs%2Fvoxpop%2Fstub-seed-audio';

let stubAudio: Uint8Array<ArrayBuffer> | null = null;

/**
 * The bytes the stub serves for any blob: three seconds of a 220 Hz tone as a
 * 16 kHz mono 16-bit WAV (~96 KB), generated once. WAV because every browser's
 * `decodeAudioData` reads it, so the dashboard's share-video render works
 * end-to-end against `dev:stack`.
 */
export function stubAudioBytes(): Uint8Array<ArrayBuffer> {
    if (stubAudio) return stubAudio;
    const sampleRate = 16_000;
    const samples = sampleRate * 3;
    const dataBytes = samples * 2;
    const buf = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(buf);
    const ascii = (offset: number, text: string) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    ascii(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    ascii(8, 'WAVE');
    ascii(12, 'fmt ');
    view.setUint32(16, 16, true); // fmt chunk size
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true); // byte rate
    view.setUint16(32, 2, true); // block align
    view.setUint16(34, 16, true); // bits per sample
    ascii(36, 'data');
    view.setUint32(40, dataBytes, true);
    for (let i = 0; i < samples; i++) {
        const t = i / sampleRate;
        // A slow swell so the audiogram's waveform has something to draw.
        const envelope = 0.3 + 0.2 * Math.sin(2 * Math.PI * 0.5 * t);
        view.setInt16(44 + i * 2, Math.round(envelope * 32767 * Math.sin(2 * Math.PI * 220 * t)), true);
    }
    stubAudio = new Uint8Array(buf);
    return stubAudio;
}

interface StubPost {
    postId: string;
    kind: 'prompt' | 'reply';
    /** The uid of the actor who authored this post. */
    authorId: string;
    text: string;
    title?: string;
    /** ISO-8601. Fixtures use fixed past dates; created posts use "now". */
    createdAt: string;
    /** Reply threading pointers (absent on prompts). */
    rootUri?: string;
    parentUri?: string;
    /** Present ⇒ the post carries an audio embed. */
    audioUrl?: string;
    durationMs?: number;
    /**
     * Transcription stage, set by `PATCH /api/v1/posts/{id}` with
     * `{ processing: { transcribe: true } }`. Absent ⇒ never opted in, which is
     * what `runReplyEnrichment` reports as `not-requested`.
     *
     * The stub settles to `ready` immediately rather than modelling `pending`.
     * Real Antiphony is asynchronous, so local dev sees the *post*-transcription
     * state without the wait — enough to exercise the enrichment path, but note
     * it does NOT reproduce the pending→ready timing the sweep exists to handle.
     */
    transcribe?: 'ready';
}

const cidFor = (postId: string) => `stub-cid-${postId}`;
const uriFor = (p: StubPost) => `at://${p.authorId}/dev.antiphony.audio.post/${p.postId}`;

// ─── Fixture (mirrors scripts/seed-dev.ts) ──────────────────────────────────

const DEV_USER = 'dev-test-user-001';
const JANE = 'seed-user-jane';
const THREAD_ROOT_URI = `at://${DEV_USER}/dev.antiphony.audio.post/seed-prompt-replies`;

const FIXTURE: StubPost[] = [
    {
        postId: 'seed-prompt-audio',
        kind: 'prompt',
        authorId: DEV_USER,
        text: '',
        title: "What's the worst first-date story you can bear to share?",
        createdAt: '2026-07-10T10:00:00.000Z',
        audioUrl: SEED_AUDIO_URL,
        durationMs: 15000,
    },
    {
        postId: 'seed-prompt-text-only',
        kind: 'prompt',
        authorId: DEV_USER,
        text: '',
        title: 'Tell me about the last song that made you cry.',
        createdAt: '2026-07-11T10:00:00.000Z',
    },
    {
        postId: 'seed-prompt-replies',
        kind: 'prompt',
        authorId: DEV_USER,
        text: '',
        title: 'One thing you believed at 18 that you now find embarrassing.',
        createdAt: '2026-07-12T10:00:00.000Z',
        audioUrl: SEED_AUDIO_URL,
        durationMs: 18000,
    },
    // Replies on seed-prompt-replies (thread root authored by DEV_USER, so they
    // surface in DEV_USER's inbox feed via rootAuthor=DEV_USER).
    {
        postId: 'seed-reply-1',
        kind: 'reply',
        authorId: DEV_USER,
        text: '',
        createdAt: '2026-07-13T09:00:00.000Z',
        rootUri: THREAD_ROOT_URI,
        parentUri: THREAD_ROOT_URI,
        audioUrl: SEED_AUDIO_URL,
        durationMs: 12000,
    },
    {
        postId: 'seed-reply-2',
        kind: 'reply',
        authorId: DEV_USER,
        text: '',
        createdAt: '2026-07-13T10:00:00.000Z',
        rootUri: THREAD_ROOT_URI,
        parentUri: THREAD_ROOT_URI,
        audioUrl: SEED_AUDIO_URL,
        durationMs: 8000,
    },
    {
        postId: 'seed-reply-3',
        kind: 'reply',
        authorId: JANE,
        text: '',
        createdAt: '2026-07-13T11:00:00.000Z',
        rootUri: THREAD_ROOT_URI,
        parentUri: THREAD_ROOT_URI,
        audioUrl: SEED_AUDIO_URL,
        durationMs: 10000,
    },
];

/**
 * The mutable store. Seeded from the fixture; `POST /api/v1/posts` appends to it
 * so a locally-created prompt/reply is immediately readable (until the BFF
 * process restarts — this is intentionally ephemeral dev state, not a database).
 */
const posts = new Map<string, StubPost>(FIXTURE.map((p) => [p.postId, p]));
let createdCount = 0;

// ─── View construction ──────────────────────────────────────────────────────

/**
 * Build the flat `AntiphonyPostView` wire shape (see `antiphony-post-view.ts`)
 * from a stored post, stamping the per-viewer `viewer` state the way Antiphony's
 * `computeViewerState` would for the given acting actor.
 */
function toPostView(p: StubPost, actingActor?: string): unknown {
    const isAuthor = actingActor != null && actingActor === p.authorId;
    // A signed-in non-author may reply to a prompt; nobody may reply to a reply
    // in this stub, and the author doesn't "reply" to their own post.
    const canReply = actingActor != null && !isAuthor && p.kind === 'prompt';
    const replyDisabledReason = canReply
        ? undefined
        : actingActor == null
          ? ('unauthenticated' as const)
          : ('not_a_participant' as const);

    return {
        uri: uriFor(p),
        cid: cidFor(p.postId),
        kind: p.kind,
        authorId: p.authorId,
        record: {
            text: p.text,
            ...(p.title ? { title: p.title } : {}),
            ...(p.kind === 'reply' && p.rootUri && p.parentUri
                ? {
                      reply: {
                          root: { uri: p.rootUri, cid: cidFor(postIdFromUri(p.rootUri)) },
                          parent: { uri: p.parentUri, cid: cidFor(postIdFromUri(p.parentUri)) },
                      },
                  }
                : {}),
            createdAt: p.createdAt,
        },
        ...(p.audioUrl
            ? {
                  embed: {
                      $type: 'dev.antiphony.embed.audio#view',
                      url: p.audioUrl,
                      ...(p.durationMs ? { durationMs: p.durationMs } : {}),
                      ...(p.transcribe
                          ? {
                                processing: { transcribe: p.transcribe },
                                transcript: {
                                    text: `Stub transcript for ${p.postId}.`,
                                    segments: [],
                                },
                            }
                          : {}),
                  },
              }
            : {}),
        viewer: {
            isAuthor,
            canReply,
            ...(replyDisabledReason ? { replyDisabledReason } : {}),
        },
    };
}

/** The uid of a reply's thread-root author (undefined if the root isn't in the store). */
function rootAuthorOf(p: StubPost): string | undefined {
    if (!p.rootUri) return undefined;
    return posts.get(postIdFromUri(p.rootUri))?.authorId;
}

// ─── Dispatch ───────────────────────────────────────────────────────────────

interface StubResponse {
    status: number;
    bodyText: string;
}

const okData = (data: unknown): StubResponse => ({
    status: 200,
    bodyText: JSON.stringify({ success: true, data }),
});

const errData = (status: number, message: string): StubResponse => ({
    status,
    bodyText: JSON.stringify({ success: false, error: { message }, requestId: 'stub' }),
});

interface StubCallOptions {
    actingActor?: string;
    forwardQuery?: boolean;
    body?: unknown;
}

/**
 * Serve one BFF→Antiphony call from the in-memory fixture. Mirrors the subset of
 * Antiphony's surface the BFF actually calls: `GET/POST /api/v1/posts`,
 * `GET /api/v1/posts/{id}`, `GET /api/v1/posts/{id}/replies`, and
 * `POST /api/v1/audio/upload`. Anything unmatched returns a logged 404 rather
 * than a 503, so an un-stubbed path fails as "not found" locally instead of
 * masquerading as a misconfigured upstream.
 */
export function stubUpstream(
    c: Context | null,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    opts: StubCallOptions,
): StubResponse {
    // The BFF bakes the query into `path` for /posts reads; org proxies use
    // forwardQuery against the inbound request. Support both.
    const url = new URL(path, 'http://stub');
    if (opts.forwardQuery && c) {
        const inbound = new URL(c.req.url, 'http://stub').searchParams;
        inbound.forEach((v, k) => url.searchParams.set(k, v));
    }
    const q = url.searchParams;
    const pathname = url.pathname;
    const actingActor = opts.actingActor;

    // POST /api/v1/audio/upload → a synthetic blob ref.
    if (method === 'POST' && pathname === '/api/v1/audio/upload') {
        return okData({
            blob: {
                $type: 'blob',
                ref: { $link: `stub-cid-blob-${Date.now()}` },
                mimeType: 'audio/webm',
                size: 123456,
            },
        });
    }

    // POST /api/v1/posts → create a prompt or reply, return its id.
    if (method === 'POST' && pathname === '/api/v1/posts') {
        const body = (opts.body ?? {}) as {
            text?: string;
            title?: string;
            reply?: { root?: { uri?: string }; parent?: { uri?: string } };
            embed?: { durationMs?: number };
        };
        const isReply = !!body.reply;
        const postId = `stub-${isReply ? 'reply' : 'prompt'}-${++createdCount}`;
        posts.set(postId, {
            postId,
            kind: isReply ? 'reply' : 'prompt',
            authorId: actingActor ?? 'unknown',
            text: body.text ?? '',
            title: body.title,
            createdAt: new Date().toISOString(),
            rootUri: body.reply?.root?.uri,
            parentUri: body.reply?.parent?.uri,
            audioUrl: SEED_AUDIO_URL,
            durationMs: body.embed?.durationMs,
        });
        return okData({ postId });
    }

    // GET /api/v1/posts/{id}/replies → direct replies (reply.parent === id), oldest first.
    const repliesMatch = pathname.match(/^\/api\/v1\/posts\/([^/]+)\/replies$/);
    if (method === 'GET' && repliesMatch) {
        const parentId = decodeURIComponent(repliesMatch[1]);
        const items = [...posts.values()]
            .filter((p) => p.kind === 'reply' && p.parentUri && postIdFromUri(p.parentUri) === parentId)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
            .map((p) => toPostView(p, actingActor));
        return okData({ items, nextCursor: null });
    }

    // GET /api/v1/posts/{id} → a single post.
    const postMatch = pathname.match(/^\/api\/v1\/posts\/([^/]+)$/);
    if (method === 'GET' && postMatch) {
        const p = posts.get(decodeURIComponent(postMatch[1]));
        if (!p) return errData(404, 'Post not found');
        return okData(toPostView(p, actingActor));
    }

    // PATCH /api/v1/posts/{id} → request processing stages (tech-debt #8, in
    // the same archive as #10 above).
    // Only `transcribe` is modelled; the other stages (denoise/trim/waveform/
    // reprocess) parse fine and are accepted as no-ops, so a caller exercising
    // them locally sees a success rather than a confusing 404.
    if (method === 'PATCH' && postMatch) {
        const p = posts.get(decodeURIComponent(postMatch[1]));
        if (!p) return errData(404, 'Post not found');
        const body = (opts.body ?? {}) as { processing?: { transcribe?: boolean } };
        if (body.processing?.transcribe) p.transcribe = 'ready';
        return okData(toPostView(p, actingActor));
    }

    // GET /api/v1/posts → list. Antiphony's real params are limit/cursor/kind/rootAuthor.
    if (method === 'GET' && pathname === '/api/v1/posts') {
        const rootAuthor = q.get('rootAuthor');
        const kind = q.get('kind');
        const limit = Number(q.get('limit')) || 50;

        let matches: StubPost[];
        if (rootAuthor) {
            // Inbox feed / search: replies whose thread root was authored by rootAuthor.
            matches = [...posts.values()].filter((p) => p.kind === 'reply' && rootAuthorOf(p) === rootAuthor);
        } else if (kind) {
            // "List the acting-actor's posts of this kind" (prompt list / by-author).
            matches = [...posts.values()].filter((p) => p.kind === kind && p.authorId === actingActor);
        } else {
            matches = [...posts.values()].filter((p) => p.authorId === actingActor);
        }
        // Reverse-chronological, matching Antiphony's feed order. (Thread order is
        // handled by the /replies branch above.)
        matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const items = matches.slice(0, limit).map((p) => toPostView(p, actingActor));
        // nextCursor is always null: the fixture is small enough to never page,
        // and a stub that never truncates keeps the client's scroll from looping.
        return okData({ items, nextCursor: null });
    }

    // The catch-all `/\/prompts$/` branch that used to sit here is gone. It
    // existed for the legacy org proxies (`/organizations/{orgId}/prompts` via
    // proxyGetToAntiphony); that route is now served natively off the real
    // `/api/v1/posts` read handled above, so the branch matched nothing and only
    // stood to swallow a genuinely unhandled path as a silent empty list.

    logger.warn({ method, path: pathname }, '[antiphony-stub] unhandled path — returning 404');
    return errData(404, 'Not found (antiphony stub)');
}
