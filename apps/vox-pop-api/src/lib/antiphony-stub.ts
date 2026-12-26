import type { Context } from 'hono';
import { NSID, SPACE_NSID, XRPC_NSID } from 'shared/nsid';
import { MAX_POSTS_BATCH } from 'shared/types/audio';
import type { StatCounts, TenantStats } from 'shared/types/stats';
import { RedriveProcessingRequestSchema, type ProcessingHealth } from 'shared/types/processing-health';
import { logger } from './logger.js';
import { postIdFromUri, publicRecordUri, spaceRecordUri, spaceUri } from './space-uri.js';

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

/**
 * The stub's stand-in for the tenant's app DID: the authority of every space
 * and of every post placed in one. Real Antiphony uses Vox Pop's pinned DID.
 */
const STUB_APP_DID = 'did:web:stub.voxpop.invalid';

/** Playback signatures last an hour on Antiphony; the stub mints the same shape. */
const STUB_PLAYBACK_TTL_SECONDS = 3600;

/**
 * `SEED_AUDIO_URL` plus a playback signature, as Antiphony serves audio stored
 * in a space (contract 0.8.0). Minted fresh on every read, as the real thing
 * is, so a caller that wrongly stores one sees it go stale. The `sig` is not a
 * real HMAC: nothing in the stub verifies it.
 */
function signedStubAudioUrl(): string {
    const exp = Math.floor(Date.now() / 1000) + STUB_PLAYBACK_TTL_SECONDS;
    return `${SEED_AUDIO_URL}&exp=${exp}&sig=stub-signature`;
}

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
    /**
     * The space this post is placed in, absent for a flat post. Fixed at
     * creation, as on Antiphony. Every reply created through the BFF since reply
     * spaces carries one; the fixture's replies don't, which is what a reply
     * from before the change looks like.
     */
    space?: StubSpaceKey;
    /** The acting actor's DID at creation (`X-Antiphony-Acting-Actor-Did`), which `keep-with-did` reads. */
    authorDid?: string;
}

interface StubSpaceKey {
    type: string;
    skey: string;
}

const cidFor = (postId: string) => `stub-cid-${postId}`;
/**
 * A flat post's URI keeps the stub's historical author-as-authority shape (the
 * seed and its tests key on it). A spaced post's follows Antiphony's 0.9.0
 * shape, the authority's DID in both the authority and the author segment.
 */
const uriFor = (p: StubPost) =>
    p.space
        ? spaceRecordUri(STUB_APP_DID, p.space, STUB_APP_DID, NSID.AudioPost, p.postId)
        : publicRecordUri(p.authorId, NSID.AudioPost, p.postId);

// ─── Fixture (mirrors scripts/seed-dev.ts) ──────────────────────────────────

const DEV_USER = 'dev-test-user-001';
const JANE = 'seed-user-jane';
const THREAD_ROOT_URI = publicRecordUri(DEV_USER, NSID.AudioPost, 'seed-prompt-replies');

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
    // Jane's own prompts. She is the seeded contact with a handle, so these are
    // what the Relationships drill-in (`PersonPrompts.tsx`) shows locally.
    {
        postId: 'seed-jane-prompt-1',
        kind: 'prompt',
        authorId: JANE,
        text: '',
        title: "What's a small kindness from a stranger you still think about?",
        createdAt: '2026-07-14T10:00:00.000Z',
        audioUrl: SEED_AUDIO_URL,
        durationMs: 14000,
    },
    {
        postId: 'seed-jane-prompt-2',
        kind: 'prompt',
        authorId: JANE,
        text: '',
        title: 'Which advice did you ignore, and were you right to?',
        createdAt: '2026-07-15T10:00:00.000Z',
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
const posts = new Map<string, StubPost>(FIXTURE.map((p) => [p.postId, { ...p }]));
let createdCount = 0;

/** Spaces by `{type}/{skey}`, with the policies the last `PUT` set. */
const spaces = new Map<string, { readPolicy: string; writePolicy: string; createdAt: string; updatedAt: string }>();
/**
 * Where each uploaded blob is stored: its space, or null for public. As on
 * Antiphony, the first upload of a CID decides and later ones never change it.
 */
const blobSpaces = new Map<string, StubSpaceKey | null>();
let uploadCount = 0;
/**
 * The deletion ledger: what Antiphony keeps of a deleted post (its URI and
 * kind, nothing else), so a read answers `410` and a repeated delete
 * `already-deleted`, as upstream (contract 0.10.0).
 */
const deletedPosts = new Map<string, { uri: string; kind: 'prompt' | 'reply' }>();

const spaceId = (space: StubSpaceKey) => `${space.type}/${space.skey}`;
const sameSpace = (a: StubSpaceKey | undefined, b: StubSpaceKey | undefined) =>
    (a ? spaceId(a) : null) === (b ? spaceId(b) : null);

/** Test hook: drop spaces and created posts, back to the fixture. */
export function resetAntiphonyStub(): void {
    posts.clear();
    for (const p of FIXTURE) posts.set(p.postId, { ...p });
    spaces.clear();
    blobSpaces.clear();
    deletedPosts.clear();
    createdCount = 0;
    uploadCount = 0;
}

// ─── View construction ──────────────────────────────────────────────────────

/**
 * A timed transcript for a stub post: the same three lines spread across the
 * post's duration (6 s when it has none), so local dev has segments to caption
 * the public prompt page and the share video from. Real segments come from
 * Antiphony's transcription; these only have to be well-formed and sorted.
 */
function stubTranscript(p: { postId: string; durationMs?: number }) {
    const lines = [
        'This is a stub transcript, timed against the recording.',
        'Real ones come from Antiphony’s transcription service.',
        `It belongs to ${p.postId}.`,
    ];
    const span = p.durationMs && p.durationMs > 0 ? p.durationMs : 6000;
    const step = Math.floor(span / lines.length);
    const segments = lines.map((text, i) => ({
        startMs: i * step,
        endMs: i === lines.length - 1 ? span : (i + 1) * step,
        text,
    }));
    return { text: lines.join(' '), segments };
}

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
                      // Audio in a space plays only from a signed, expiring URL.
                      url: p.space ? signedStubAudioUrl() : p.audioUrl,
                      ...(p.durationMs ? { durationMs: p.durationMs } : {}),
                      ...(p.transcribe
                          ? {
                                processing: { transcribe: p.transcribe },
                                transcript: stubTranscript(p),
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

const errData = (status: number, message: string, code?: string): StubResponse => ({
    status,
    bodyText: JSON.stringify({ success: false, error: { message, ...(code ? { code } : {}) }, requestId: 'stub' }),
});

// ─── XRPC ────────────────────────────────────────────────────────────────────

/** An XRPC error, in XRPC's own shape: `{ error, message }`, no envelope. */
const xrpcError = (status: number, error: string, message: string): StubResponse => ({
    status,
    bodyText: JSON.stringify({ error, message }),
});

/** An XRPC success: the bare body. */
const xrpcOk = (body: unknown): StubResponse => ({ status: 200, bodyText: JSON.stringify(body) });

const DAY_MS = 24 * 60 * 60 * 1000;

/** Posts, prompts and replies over `rows`. `posts` is `prompts + replies`, as upstream defines it. */
function countPosts(rows: StubPost[]): StatCounts {
    const prompts = rows.filter((p) => p.kind === 'prompt').length;
    const replies = rows.filter((p) => p.kind === 'reply').length;
    return { posts: prompts + replies, prompts, replies };
}

/**
 * `dev.antiphony.tenant.getStats`, computed from the stub's own store so the
 * numbers agree with what every other stub read serves: deleted posts are
 * gone from it, created ones are in it. The fixture's dates are months old, so
 * locally the windows count only what was created since the BFF started.
 *
 * `remotePosts` is all zeroes because the stub models no remote posts — the
 * same answer real Antiphony gives a tenant that registered none.
 */
function stubTenantStats(now: number): TenantStats {
    const all = [...posts.values()];
    const since = (ms: number) => all.filter((p) => Date.parse(p.createdAt) >= now - ms);
    const zero = { posts: 0, prompts: 0, replies: 0 };
    return {
        posts: {
            totals: countPosts(all),
            windows: { last24h: countPosts(since(DAY_MS)), last7d: countPosts(since(7 * DAY_MS)) },
        },
        remotePosts: { totals: zero, windows: { last24h: zero, last7d: zero } },
        asOf: new Date(now).toISOString(),
    };
}

/**
 * `dev.antiphony.tenant.getProcessingHealth`, from the stub's store.
 *
 * The stub models one stage, `transcribe`, and settles it `ready` at once (see
 * `StubPost.transcribe`), so locally nothing is ever stuck or failed and the
 * other stages count zero. That is a faithful answer for what the stub does,
 * not a sample of production: the Processing screen's failure and stuck lists
 * render empty in local dev.
 */
function stubProcessingHealth(now: number): ProcessingHealth {
    const windowStart = now - 7 * DAY_MS;
    const zero = () => ({ pending: 0, ready: 0, failed: 0, skipped: 0 });
    const ready = [...posts.values()].filter(
        (p) => p.transcribe === 'ready' && Date.parse(p.createdAt) >= windowStart,
    ).length;
    return {
        asOf: new Date(now).toISOString(),
        windowStart: new Date(windowStart).toISOString(),
        stages: {
            transcribe: { ...zero(), ready },
            denoise: zero(),
            trim: zero(),
            waveform: zero(),
            assess: zero(),
        },
        stuck: { count: 0, items: [] },
        failed: { count: 0, items: [] },
        stuckAfterMinutes: 30,
    };
}

/**
 * Serve one `/xrpc/{nsid}` call. Answers in XRPC's shapes throughout — a bare
 * body on success, `{ error, message }` on failure — so the XRPC caller's
 * parsing is exercised locally exactly as against the real platform. An
 * unmodelled method is `501 MethodNotImplemented`, atproto's name for it,
 * rather than the REST stub's 404 envelope.
 */
function stubXrpc(method: string, nsid: string, q: URLSearchParams, opts: StubCallOptions): StubResponse {
    const actingActor = opts.actingActor ?? 'stub-viewer';

    if (nsid === XRPC_NSID.GetPost) {
        if (method !== 'GET') return xrpcError(400, 'InvalidRequest', `${nsid} is a query; use GET`);
        const id = q.get('id');
        if (!id) return xrpcError(400, 'InvalidRequest', 'Missing required param: id');
        if (deletedPosts.has(id)) return xrpcError(410, 'PostDeleted', 'Post deleted');
        const p = posts.get(id);
        if (!p) return xrpcError(404, 'RecordNotFound', `Post not found: ${id}`);
        return xrpcOk(toPostView(p, actingActor));
    }

    if (nsid === XRPC_NSID.GetPosts) {
        if (method !== 'GET') return xrpcError(400, 'InvalidRequest', `${nsid} is a query; use GET`);
        const ids = [...new Set(q.getAll('ids'))];
        if (ids.length === 0) return xrpcError(400, 'InvalidRequest', 'Missing required param: ids');
        if (ids.length > MAX_POSTS_BATCH) return xrpcError(400, 'InvalidRequest', `ids: at most ${MAX_POSTS_BATCH}`);
        // As upstream: missing and deleted posts are left out, not errors.
        const found = ids.flatMap((id) => {
            const p = deletedPosts.has(id) ? undefined : posts.get(id);
            return p ? [toPostView(p, actingActor)] : [];
        });
        return xrpcOk({ posts: found });
    }

    if (nsid === XRPC_NSID.ListPosts) {
        if (method !== 'GET') return xrpcError(400, 'InvalidRequest', `${nsid} is a query; use GET`);
        const rootAuthor = q.get('rootAuthor');
        const kind = q.get('kind');
        const limit = Number(q.get('limit')) || 50;

        let matches: StubPost[];
        if (rootAuthor) {
            matches = [...posts.values()].filter((p) => p.kind === 'reply' && rootAuthorOf(p) === rootAuthor);
        } else if (kind) {
            matches = [...posts.values()].filter((p) => p.kind === kind && p.authorId === actingActor);
        } else {
            matches = [...posts.values()].filter((p) => p.authorId === actingActor);
        }
        matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const postsPage = matches.slice(0, limit).map((p) => toPostView(p, actingActor));
        return xrpcOk({ posts: postsPage });
    }

    if (nsid === XRPC_NSID.GetThread) {
        if (method !== 'GET') return xrpcError(400, 'InvalidRequest', `${nsid} is a query; use GET`);
        const id = q.get('id');
        if (!id) return xrpcError(400, 'InvalidRequest', 'Missing required param: id');
        if (deletedPosts.has(id)) return xrpcError(410, 'PostDeleted', 'Post deleted');
        const parent = posts.get(id);
        if (!parent) return xrpcError(404, 'RecordNotFound', `Post not found: ${id}`);
        const replies = [...posts.values()]
            .filter((p) => p.kind === 'reply' && p.parentUri && postIdFromUri(p.parentUri) === id)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
            .map((p) => toPostView(p, actingActor));
        return xrpcOk({ parent: toPostView(parent, actingActor), replies, cursor: null });
    }

    if (nsid === XRPC_NSID.GetStats) {
        if (method !== 'GET') return xrpcError(400, 'InvalidRequest', `${nsid} is a query; use GET`);
        return xrpcOk(stubTenantStats(Date.now()));
    }

    if (nsid === XRPC_NSID.GetProcessingHealth) {
        if (method !== 'GET') return xrpcError(400, 'InvalidRequest', `${nsid} is a query; use GET`);
        return xrpcOk(stubProcessingHealth(Date.now()));
    }

    // `redriveProcessing`: input `{ id, retryFailed? }`, tenant-level. The stub
    // has nothing pending or failed to re-queue (see `stubProcessingHealth`),
    // so a post that requested processing answers "nothing dispatched" with
    // its statuses; one that never did gets upstream's `NoProcessingRequested`.
    if (nsid === XRPC_NSID.RedriveProcessing) {
        if (method !== 'POST') return xrpcError(400, 'InvalidRequest', `${nsid} is a procedure; use POST`);
        const parsed = RedriveProcessingRequestSchema.safeParse(opts.body ?? {});
        if (!parsed.success) return xrpcError(400, 'InvalidRequest', 'id: Required');
        const input = parsed.data;
        const p = posts.get(input.id);
        if (!p) return xrpcError(404, 'RecordNotFound', `Post not found: ${input.id}`);
        if (!p.transcribe) return xrpcError(400, 'NoProcessingRequested', 'The post never requested processing');
        return xrpcOk({ dispatched: false, stages: { transcribe: p.transcribe } });
    }

    // `reprocessPost`: input `{ id, processing }`, author only, answers with the
    // post view. Modelled as the REST PATCH below is: `transcribe` settles to
    // `ready` at once (see `StubPost.transcribe`), the other stages are accepted
    // and ignored. Upstream's error names, so the BFF's mapping is exercised.
    if (nsid === XRPC_NSID.ReprocessPost) {
        if (method !== 'POST') return xrpcError(400, 'InvalidRequest', `${nsid} is a procedure; use POST`);
        const input = (opts.body ?? {}) as { id?: unknown; processing?: { transcribe?: boolean } };
        if (typeof input.id !== 'string' || !input.processing) {
            return xrpcError(400, 'InvalidRequest', 'Input must be { id, processing }');
        }
        const p = posts.get(input.id);
        if (!p) return xrpcError(404, 'RecordNotFound', 'Post not found');
        if (opts.actingActor !== p.authorId) return xrpcError(403, 'Forbidden', 'Only the author may reprocess a post');
        if (input.processing.transcribe) p.transcribe = 'ready';
        return xrpcOk(toPostView(p, opts.actingActor));
    }

    if (nsid === XRPC_NSID.DeletePost) {
        if (method !== 'POST') return xrpcError(400, 'InvalidRequest', `${nsid} is a procedure; use POST`);
        const input = (opts.body ?? {}) as { id?: unknown; replies?: unknown };
        if (typeof input.id !== 'string' || !input.id) {
            return xrpcError(400, 'InvalidRequest', 'Input must include id');
        }
        const policy = parsePolicy(input.replies);
        if (!policy) return xrpcError(400, 'InvalidRequest', 'Invalid replies policy');
        if (deletedPosts.has(input.id)) {
            return xrpcOk({ status: 'already-deleted', complete: true, deleted: [], kept: [] });
        }
        const p = posts.get(input.id);
        if (!p) return xrpcError(404, 'RecordNotFound', 'Post not found');
        return xrpcOk({ status: 'deleted', complete: true, ...deletePostsWithPolicy([p], policy) });
    }

    if (nsid === XRPC_NSID.EraseAuthor) {
        if (method !== 'POST') return xrpcError(400, 'InvalidRequest', `${nsid} is a procedure; use POST`);
        const input = (opts.body ?? {}) as { authorId?: unknown; replies?: unknown };
        if (typeof input.authorId !== 'string' || !input.authorId) {
            return xrpcError(400, 'InvalidRequest', 'Input must include authorId');
        }
        const policy = parsePolicy(input.replies);
        if (!policy) return xrpcError(400, 'InvalidRequest', 'Invalid replies policy');
        const own = [...posts.values()].filter((p) => p.authorId === input.authorId);
        return xrpcOk({ complete: true, ...deletePostsWithPolicy(own, policy) });
    }

    if (nsid === XRPC_NSID.UploadAudio) {
        if (method !== 'POST') return xrpcError(400, 'InvalidRequest', `${nsid} is a procedure; use POST`);
        const spaceType = q.get('spaceType');
        const skey = q.get('skey');
        const space = spaceType && skey ? { type: spaceType, skey } : undefined;
        if (space && !spaces.has(spaceId(space))) return xrpcError(404, 'RecordNotFound', 'Space not found');

        const cid = `stub-cid-blob-${Date.now()}-${++uploadCount}`;
        blobSpaces.set(cid, space ?? null);
        return xrpcOk({
            blob: {
                $type: 'blob',
                ref: { $link: cid },
                mimeType: opts.rawBody?.contentType || 'audio/webm',
                size: opts.rawBody?.bytes.size || 123456,
            },
            ...(space ? { space } : {}),
        });
    }

    if (nsid === XRPC_NSID.CreatePost) {
        if (method !== 'POST') return xrpcError(400, 'InvalidRequest', `${nsid} is a procedure; use POST`);
        const body = (opts.body ?? {}) as {
            text?: string;
            title?: string;
            reply?: { root?: { uri?: string }; parent?: { uri?: string } };
            embed?: { durationMs?: number; audio?: { ref?: { $link?: string } } };
            space?: StubSpaceKey;
            processing?: { transcribe?: boolean };
        };
        const isReply = !!body.reply;
        const parent = body.reply?.parent?.uri ? posts.get(postIdFromUri(body.reply.parent.uri)) : undefined;
        if (isReply && !parent) return xrpcError(404, 'RecordNotFound', 'Parent post not found');
        if (parent?.space && body.space && !sameSpace(parent.space, body.space)) {
            return xrpcError(400, 'InvalidRequest', "A reply must be placed in its parent's space");
        }
        const space = parent?.space ?? body.space;
        if (space && !parent?.space && !spaces.has(spaceId(space))) {
            return xrpcError(404, 'RecordNotFound', 'Space not found');
        }

        const cid = body.embed?.audio?.ref?.$link;
        if (cid !== undefined) {
            const stored = blobSpaces.get(cid);
            if (stored === undefined && space) {
                return xrpcError(400, 'InvalidRequest', 'Audio not found: upload it into the space first');
            }
            if (stored !== undefined && !sameSpace(stored ?? undefined, space)) {
                return xrpcError(
                    400,
                    'InvalidRequest',
                    space
                        ? stored
                            ? 'This audio was uploaded into a different space'
                            : 'This audio was uploaded as public; upload it into the space to post it there'
                        : "This audio was uploaded into a space; a public post can't use it",
                );
            }
        }

        const postId = `stub-${isReply ? 'reply' : 'prompt'}-${++createdCount}`;
        const created: StubPost = {
            postId,
            kind: isReply ? 'reply' : 'prompt',
            authorId: opts.actingActor ?? 'unknown',
            text: body.text ?? '',
            title: body.title,
            createdAt: new Date().toISOString(),
            rootUri: body.reply?.root?.uri,
            parentUri: body.reply?.parent?.uri,
            audioUrl: SEED_AUDIO_URL,
            durationMs: body.embed?.durationMs,
            // A reply in an inbox stays untranscribed, so the seeded fallback
            // transcripts show; one to a private prompt follows its request.
            ...((!isReply || space?.type === SPACE_NSID.Private) && body.processing?.transcribe
                ? { transcribe: 'ready' as const }
                : {}),
            ...(space ? { space } : {}),
            ...(opts.actingActorDid ? { authorDid: opts.actingActorDid } : {}),
        };
        posts.set(postId, created);
        return xrpcOk({ uri: uriFor(created), cid: cidFor(postId) });
    }

    if (method === 'GET' && nsid === XRPC_NSID.GetSpace) {
        const type = q.get('type');
        const skey = q.get('skey');
        if (!type || !skey) return xrpcError(400, 'InvalidRequest', 'type and skey are required');
        const space = { type, skey };
        const found = spaces.get(spaceId(space));
        if (!found) return xrpcError(404, 'RecordNotFound', 'Space not found');
        return xrpcOk({ uri: spaceUri(STUB_APP_DID, space), authority: STUB_APP_DID, type, skey, ...found });
    }

    if (method === 'POST' && nsid === XRPC_NSID.PutSpace) {
        const body = (opts.body ?? {}) as {
            type?: string;
            skey?: string;
            readPolicy?: string;
            writePolicy?: string;
        };
        if (!body.type || !body.skey) return xrpcError(400, 'InvalidRequest', 'type and skey are required');
        const space = { type: body.type, skey: body.skey };
        const now = new Date().toISOString();
        const config = {
            readPolicy: body.readPolicy ?? 'member-list',
            writePolicy: body.writePolicy ?? 'member-list',
            createdAt: spaces.get(spaceId(space))?.createdAt ?? now,
            updatedAt: now,
        };
        spaces.set(spaceId(space), config);
        return xrpcOk({ uri: spaceUri(STUB_APP_DID, space), authority: STUB_APP_DID, ...space, ...config });
    }

    if (method === 'POST' && nsid === XRPC_NSID.DeleteSpace) {
        const body = (opts.body ?? {}) as { type?: string; skey?: string };
        if (!body.type || !body.skey) return xrpcError(400, 'InvalidRequest', 'type and skey are required');
        const space = { type: body.type, skey: body.skey };
        if (!spaces.has(spaceId(space))) return xrpcOk({ deleted: false });
        const occupied = [...posts.values()].some((p) => p.space && sameSpace(p.space, space));
        if (occupied) return xrpcError(409, 'SpaceNotEmpty', 'Space is not empty');
        spaces.delete(spaceId(space));
        return xrpcOk({ deleted: true });
    }

    logger.warn({ method, nsid }, '[antiphony-stub] unhandled XRPC method — returning 501');
    return xrpcError(501, 'MethodNotImplemented', `${nsid} is not implemented by the antiphony stub`);
}

type StubRepliesPolicy = 'delete' | 'keep' | 'keep-with-did';

/**
 * Delete `targets` and apply `policy` to every reply below them, the way
 * Antiphony's `post-deletion.ts` does (its `specs/deletion.md` § 3.2), minus
 * the paging: the fixture is small enough that one call always completes.
 * `targets` are always deleted; the policy only governs the replies under them.
 */
function deletePostsWithPolicy(
    targets: StubPost[],
    policy: StubRepliesPolicy,
): { deleted: { postId: string; uri: string; kind: 'prompt' | 'reply' }[]; kept: { postId: string; uri: string }[] } {
    const doomed = new Set(targets.map((p) => p.postId));
    const kept: { postId: string; uri: string }[] = [];
    // Walk the subtrees breadth-first. Each reply is judged on its own, so a
    // kept reply's own children are still walked.
    const queue = [...targets];
    const seen = new Set<string>();
    while (queue.length > 0) {
        const parent = queue.shift()!;
        if (seen.has(parent.postId)) continue;
        seen.add(parent.postId);
        const parentUri = uriFor(parent);
        for (const child of posts.values()) {
            if (child.kind !== 'reply' || child.parentUri !== parentUri) continue;
            queue.push(child);
            if (doomed.has(child.postId)) continue;
            const keep = policy === 'keep' || (policy === 'keep-with-did' && !!child.authorDid);
            if (keep) kept.push({ postId: child.postId, uri: uriFor(child) });
            else doomed.add(child.postId);
        }
    }
    const deleted = [...doomed].map((id) => {
        const p = posts.get(id)!;
        const ref = { postId: id, uri: uriFor(p), kind: p.kind };
        deletedPosts.set(id, { uri: ref.uri, kind: ref.kind });
        posts.delete(id);
        return ref;
    });
    return { deleted, kept };
}

const parsePolicy = (raw: unknown): StubRepliesPolicy | null =>
    raw === undefined || raw === null
        ? 'delete'
        : raw === 'delete' || raw === 'keep' || raw === 'keep-with-did'
          ? raw
          : null;

interface StubCallOptions {
    actingActor?: string;
    actingActorDid?: string;
    forwardQuery?: boolean;
    body?: unknown;
    formData?: FormData;
    rawBody?: { bytes: Blob; contentType: string };
}

/**
 * Serve one BFF→Antiphony call from the in-memory fixture. Mirrors the subset of
 * Antiphony's surface the BFF actually calls: the XRPC methods in `stubXrpc`
 * (`dev.antiphony.tenant.getStats` and `dev.antiphony.audio.reprocessPost`), `GET/POST /api/v1/posts`,
 * `GET /api/v1/posts/{id}`, `GET /api/v1/posts/{id}/replies`,
 * `POST /api/v1/audio/upload`, `PUT`/`GET`/`DELETE /api/v1/spaces/{type}/{skey}`,
 * and the deletion surface of contract 0.10.0: `DELETE /api/v1/posts/{id}`,
 * `POST /api/v1/authors/{id}/erase`, and a `410` for a deleted post.
 *
 * Spaces are modelled as far as the BFF depends on them (Antiphony contract
 * 0.8.0–0.9.x): uploads into a space, the placement checks on create (the
 * space must exist, the audio must be stored where the post goes, a reply to a
 * spaced post stays in its space), and signed playback URLs for spaced posts. Anything unmatched returns a logged 404 rather
 * than a 503, so an un-stubbed path fails as "not found" locally instead of
 * masquerading as a misconfigured upstream.
 */
export function stubUpstream(
    c: Context | null,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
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

    // XRPC (`/xrpc/{nsid}`) has its own body shapes; keep it out of the REST
    // branches below, whose fall-through answers with a REST envelope.
    if (pathname.startsWith('/xrpc/')) {
        return stubXrpc(method, decodeURIComponent(pathname.slice('/xrpc/'.length)), q, opts);
    }

    // PUT /api/v1/spaces/{type}/{skey} → create or replace a space's policies.
    // GET reads one. An omitted policy goes back to `member-list`, as upstream.
    const spaceMatch = pathname.match(/^\/api\/v1\/spaces\/([^/]+)\/([^/]+)$/);
    if (spaceMatch) {
        const space = { type: decodeURIComponent(spaceMatch[1]), skey: decodeURIComponent(spaceMatch[2]) };
        const view = (policies: { readPolicy: string; writePolicy: string }) => ({
            uri: spaceUri(STUB_APP_DID, space),
            type: space.type,
            skey: space.skey,
            readPolicy: policies.readPolicy,
            writePolicy: policies.writePolicy,
        });
        if (method === 'PUT') {
            const body = (opts.body ?? {}) as { readPolicy?: string; writePolicy?: string };
            const policies = {
                readPolicy: body.readPolicy ?? 'member-list',
                writePolicy: body.writePolicy ?? 'member-list',
            };
            const now = new Date().toISOString();
            spaces.set(spaceId(space), { ...policies, createdAt: now, updatedAt: now });
            return okData(view(policies));
        }
        if (method === 'GET') {
            const found = spaces.get(spaceId(space));
            return found ? okData(view(found)) : errData(404, 'Space not found');
        }
        // DELETE → only an empty space; `deleted: false` when there was none.
        if (method === 'DELETE') {
            if (!spaces.has(spaceId(space))) return okData({ deleted: false });
            const occupied = [...posts.values()].some((p) => p.space && sameSpace(p.space, space));
            if (occupied) return errData(409, 'Space is not empty', 'SPACE_NOT_EMPTY');
            spaces.delete(spaceId(space));
            return okData({ deleted: true });
        }
    }

    // POST /api/v1/authors/{authorId}/erase → delete everything the author
    // wrote, applying `replies` to other people's replies below it.
    const eraseMatch = pathname.match(/^\/api\/v1\/authors\/([^/]+)\/erase$/);
    if (method === 'POST' && eraseMatch) {
        const authorId = decodeURIComponent(eraseMatch[1]);
        const policy = parsePolicy((opts.body as { replies?: unknown } | undefined)?.replies);
        if (!policy) return errData(400, 'Invalid replies policy');
        const own = [...posts.values()].filter((p) => p.authorId === authorId);
        return okData({ complete: true, ...deletePostsWithPolicy(own, policy) });
    }

    // POST /api/v1/audio/upload → a synthetic blob ref, stored in a space when
    // the form names one (`spaceType` + `skey`), which must exist.
    if (method === 'POST' && pathname === '/api/v1/audio/upload') {
        const spaceType = opts.formData?.get('spaceType');
        const skey = opts.formData?.get('skey');
        const space =
            typeof spaceType === 'string' && typeof skey === 'string' ? { type: spaceType, skey } : undefined;
        if (space && !spaces.has(spaceId(space))) return errData(404, 'Space not found');

        const cid = `stub-cid-blob-${Date.now()}-${++uploadCount}`;
        blobSpaces.set(cid, space ?? null);
        return okData({
            blob: {
                $type: 'blob',
                ref: { $link: cid },
                mimeType: 'audio/webm',
                size: 123456,
            },
            ...(space ? { space } : {}),
        });
    }

    // POST /api/v1/posts → create a prompt or reply, return its id.
    if (method === 'POST' && pathname === '/api/v1/posts') {
        const body = (opts.body ?? {}) as {
            text?: string;
            title?: string;
            reply?: { root?: { uri?: string }; parent?: { uri?: string } };
            embed?: { durationMs?: number; audio?: { ref?: { $link?: string } } };
            space?: StubSpaceKey;
            processing?: { transcribe?: boolean };
        };
        const isReply = !!body.reply;

        // Placement, as `AudioPostService.createPost` decides it: a reply to a
        // post in a space stays in that space (naming another is a 400); a
        // prompt, or a reply to a flat post, may name a space, which must exist.
        const parent = body.reply?.parent?.uri ? posts.get(postIdFromUri(body.reply.parent.uri)) : undefined;
        if (isReply && !parent) return errData(404, 'Parent post not found');
        if (parent?.space && body.space && !sameSpace(parent.space, body.space)) {
            return errData(400, "A reply must be placed in its parent's space");
        }
        const space = parent?.space ?? body.space;
        if (space && !parent?.space && !spaces.has(spaceId(space))) return errData(404, 'Space not found');

        // The audio must be stored where the post goes. Audio the stub never
        // saw (a hand-built ref) passes on a flat post, as on Antiphony.
        const cid = body.embed?.audio?.ref?.$link;
        if (cid !== undefined) {
            const stored = blobSpaces.get(cid);
            if (stored === undefined && space) return errData(400, 'Audio not found: upload it into the space first');
            if (stored !== undefined && !sameSpace(stored ?? undefined, space)) {
                return errData(
                    400,
                    space
                        ? stored
                            ? 'This audio was uploaded into a different space'
                            : 'This audio was uploaded as public; upload it into the space to post it there'
                        : "This audio was uploaded into a space; a public post can't use it",
                );
            }
        }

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
            // Create-time transcription, as `POST /api/v1/prompts` asks for it.
            // Prompts only: replies also opt in at create, but local reply
            // enrichment is built on there being NO Antiphony transcript
            // (`docs/local-dev.md` § seeded data), and honouring it here would
            // send every local reply down the Workers AI path instead.
            ...(!isReply && body.processing?.transcribe ? { transcribe: 'ready' as const } : {}),
            ...(space ? { space } : {}),
            ...(opts.actingActorDid ? { authorDid: opts.actingActorDid } : {}),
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
        const id = decodeURIComponent(postMatch[1]);
        if (deletedPosts.has(id)) return errData(410, 'Post deleted', 'POST_DELETED');
        const p = posts.get(id);
        if (!p) return errData(404, 'Post not found');
        return okData(toPostView(p, actingActor));
    }

    // DELETE /api/v1/posts/{id}?replies= → the post and its subtree.
    if (method === 'DELETE' && postMatch) {
        const id = decodeURIComponent(postMatch[1]);
        const policy = parsePolicy(q.get('replies') ?? undefined);
        if (!policy) return errData(400, 'Invalid replies policy');
        if (deletedPosts.has(id)) return okData({ status: 'already-deleted', complete: true, deleted: [], kept: [] });
        const p = posts.get(id);
        if (!p) return errData(404, 'Post not found');
        return okData({ status: 'deleted', complete: true, ...deletePostsWithPolicy([p], policy) });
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
