import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHmac } from 'node:crypto';

/**
 * `POST /api/v1/webhooks/antiphony` — Antiphony's signed webhooks.
 *
 * Driven through the real app and the real `verifyWebhookSignature`: every
 * signature here is a real HMAC-SHA256 computed with `node:crypto`, so a test
 * that passes proves the receiver checks the bytes it was sent. Only the work
 * behind the response is faked (the enrichment pull and the Postgres deletes),
 * and `runAfterResponse` is captured so a test can await that work.
 */

vi.mock('../../../lib/reply-enrichment.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/reply-enrichment.js')>()),
    runReplyEnrichment: vi.fn(),
}));

vi.mock('../../../lib/ports/bindings.js', async (orig) => {
    const actual = await orig<typeof import('../../../lib/ports/bindings.js')>();
    return {
        ...actual,
        deletePostAppState: vi.fn(async () => undefined),
        forgetReplyCounters: vi.fn(async () => undefined),
        replyAppEnrichmentService: { get: vi.fn() },
    };
});

vi.mock('../../../lib/after-response.js', () => ({ runAfterResponse: vi.fn() }));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { runReplyEnrichment } = await import('../../../lib/reply-enrichment.js');
const { deletePostAppState, forgetReplyCounters, replyAppEnrichmentService } = await import('../../../lib/ports/bindings.js');
const { runAfterResponse } = await import('../../../lib/after-response.js');

const PATH = '/api/v1/webhooks/antiphony';
const SECRET = 's'.repeat(40);
const URI = 'at://did:plc:author/dev.antiphony.audio.post/r1';
const SPACE_URI = 'at://did:plc:org/space/audio.voxpop.space.replies/p1';

const sign = (body: string, secret = SECRET) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

/** POST a raw body, signed with the real secret unless `signature` says otherwise. */
function post(body: string, opts: { signature?: string | null } = {}) {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'X-Antiphony-Event-Id': 'evt-1' };
    const signature = opts.signature === undefined ? sign(body) : opts.signature;
    if (signature !== null) headers['X-Antiphony-Signature'] = signature;
    return app().request(PATH, { method: 'POST', headers, body });
}

const now = () => new Date().toISOString();

const stageSettled = (over: Record<string, unknown> = {}) => ({
    type: 'stage.settled',
    postId: 'r1',
    uri: URI,
    originAppId: 'vox-pop',
    stage: 'transcribe',
    status: 'ready',
    occurredAt: now(),
    ...over,
});

const postDeleted = (over: Record<string, unknown> = {}) => ({
    type: 'post.deleted',
    postId: 'r1',
    uri: URI,
    kind: 'reply',
    originAppId: 'vox-pop',
    occurredAt: now(),
    ...over,
});

/** Await whatever the route handed to `runAfterResponse`, or nothing if it handed nothing. */
async function afterResponseWork(): Promise<void> {
    await Promise.all(vi.mocked(runAfterResponse).mock.calls.map(([, work]) => work));
}

beforeEach(() => {
    vi.stubEnv('ANTIPHONY_WEBHOOK_SECRET', SECRET);
    vi.mocked(runReplyEnrichment).mockResolvedValue({ status: 'scored' });
    vi.mocked(replyAppEnrichmentService.get).mockResolvedValue({ id: 'r1', aiStatus: 'pending' });
});

describe('POST /api/v1/webhooks/antiphony — authentication', () => {
    it('accepts a validly signed event', async () => {
        const res = await post(JSON.stringify(stageSettled()));

        expect(res.status).toBe(202);
        expect(await res.json()).toEqual({ success: true, data: { received: true, handled: true } });
    });

    it('rejects a wrong signature with 401 and does no work', async () => {
        const body = JSON.stringify(stageSettled());
        const res = await post(body, { signature: sign(body, 'w'.repeat(40)) });

        expect(res.status).toBe(401);
        expect((await res.json()).error.code).toBe('invalid_signature');
        expect(runAfterResponse).not.toHaveBeenCalled();
    });

    it('rejects a missing signature with 401', async () => {
        const res = await post(JSON.stringify(stageSettled()), { signature: null });

        expect(res.status).toBe(401);
        expect(runAfterResponse).not.toHaveBeenCalled();
    });

    it('rejects a signature over different bytes (a body edited after signing)', async () => {
        const signed = JSON.stringify(stageSettled());
        const res = await post(JSON.stringify(stageSettled({ postId: 'r2' })), { signature: sign(signed) });

        expect(res.status).toBe(401);
    });

    it.each([
        ['unset', undefined],
        ['shorter than 32 characters', 'x'.repeat(31)],
    ])('answers 503 and processes nothing when the secret is %s', async (_label, value) => {
        vi.stubEnv('ANTIPHONY_WEBHOOK_SECRET', value);
        const res = await post(JSON.stringify(stageSettled()));

        expect(res.status).toBe(503);
        expect(runAfterResponse).not.toHaveBeenCalled();
    });

    it('verifies over the exact raw bytes: odd whitespace and key order still pass', async () => {
        const occurredAt = now();
        // Not what JSON.stringify would produce from the parsed object, so a
        // receiver that re-serialised before verifying would fail here.
        const body =
            `{\n  "status" :"ready",   "stage":"transcribe",\t"type": "stage.settled",\n` +
            `  "occurredAt": "${occurredAt}", "originAppId":"vox-pop", "uri":"${URI}", "postId":"r1"\n}\n`;
        const res = await post(body);

        expect(res.status).toBe(202);
        await afterResponseWork();
        expect(runReplyEnrichment).toHaveBeenCalledWith('r1');
    });

    it('refuses a body over the size cap with 413', async () => {
        const body = JSON.stringify(stageSettled({ padding: 'x'.repeat(70 * 1024) }));
        const res = await post(body);

        expect(res.status).toBe(413);
        expect(runAfterResponse).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/webhooks/antiphony — parsing and freshness', () => {
    it('answers 400 for a signed body that is not JSON', async () => {
        const res = await post('not json');

        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('invalid_json');
    });

    it('acknowledges an unknown event type with 2xx and ignores it', async () => {
        const res = await post(JSON.stringify({ type: 'post.renamed', occurredAt: now(), whatever: 1 }));

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { received: true, handled: false } });
        expect(runAfterResponse).not.toHaveBeenCalled();
    });

    it('answers 400 for a known type whose body fails its schema', async () => {
        const res = await post(JSON.stringify(stageSettled({ stage: 'transcode' })));

        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('validation_failed');
        expect(runAfterResponse).not.toHaveBeenCalled();
    });

    it('rejects an occurredAt more than 10 minutes old', async () => {
        const occurredAt = new Date(Date.now() - 11 * 60 * 1000).toISOString();
        const res = await post(JSON.stringify(stageSettled({ occurredAt })));

        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('webhook_stale');
        expect(runAfterResponse).not.toHaveBeenCalled();
    });

    it('rejects an occurredAt more than 2 minutes in the future', async () => {
        const occurredAt = new Date(Date.now() + 3 * 60 * 1000).toISOString();
        const res = await post(JSON.stringify(stageSettled({ occurredAt })));

        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('webhook_future');
    });

    it('accepts small clock skew in either direction', async () => {
        for (const offset of [-9 * 60 * 1000, 60 * 1000]) {
            const occurredAt = new Date(Date.now() + offset).toISOString();
            const res = await post(JSON.stringify(stageSettled({ occurredAt })));
            expect(res.status).toBe(202);
        }
    });
});

describe('POST /api/v1/webhooks/antiphony — stage.settled', () => {
    it('runs the enrichment pull after the response for a hosted transcribe settle', async () => {
        await post(JSON.stringify(stageSettled()));
        await afterResponseWork();

        expect(runReplyEnrichment).toHaveBeenCalledWith('r1');
    });

    it('does not consume status: a failed settle triggers the same re-read', async () => {
        await post(JSON.stringify(stageSettled({ status: 'failed' })));
        await afterResponseWork();

        expect(runReplyEnrichment).toHaveBeenCalledWith('r1');
    });

    it('re-reads on every delivery of the same settle, never "ignore if seen"', async () => {
        const body = JSON.stringify(stageSettled());
        await post(body);
        await post(body);
        await afterResponseWork();

        expect(runReplyEnrichment).toHaveBeenCalledTimes(2);
    });

    it('does nothing for a remote post (no postId)', async () => {
        const res = await post(JSON.stringify(stageSettled({ postId: undefined })));
        await afterResponseWork();

        expect(res.status).toBe(202);
        expect(replyAppEnrichmentService.get).not.toHaveBeenCalled();
        expect(runReplyEnrichment).not.toHaveBeenCalled();
    });

    it.each(['denoise', 'trim', 'waveform'])('does not trigger enrichment when %s settles', async (stage) => {
        await post(JSON.stringify(stageSettled({ stage })));
        await afterResponseWork();

        expect(runReplyEnrichment).not.toHaveBeenCalled();
    });

    it('is a quiet no-op for a post with no enrichment record (a prompt)', async () => {
        vi.mocked(replyAppEnrichmentService.get).mockResolvedValue(null);
        await post(JSON.stringify(stageSettled({ postId: 'p1' })));
        await afterResponseWork();

        expect(runReplyEnrichment).not.toHaveBeenCalled();
    });

    it('is a no-op for a reply that was never put into the enrichment pipeline', async () => {
        vi.mocked(replyAppEnrichmentService.get).mockResolvedValue({ id: 'r1', notes: 'triage only' });
        await post(JSON.stringify(stageSettled()));
        await afterResponseWork();

        expect(runReplyEnrichment).not.toHaveBeenCalled();
    });

    it('logs and swallows a failure in the after-response work', async () => {
        vi.mocked(runReplyEnrichment).mockRejectedValue(new Error('boom'));
        const res = await post(JSON.stringify(stageSettled()));

        expect(res.status).toBe(202);
        await expect(afterResponseWork()).resolves.toBeUndefined();
    });
});

describe('POST /api/v1/webhooks/antiphony — post.deleted', () => {
    it.each(['reply', 'prompt'])('removes the app state of a deleted %s', async (kind) => {
        await post(JSON.stringify(postDeleted({ kind, postId: 'x1' })));
        await afterResponseWork();

        expect(deletePostAppState).toHaveBeenCalledWith(['x1']);
    });

    it('is safe to repeat: a second delivery runs only the same idempotent deletes', async () => {
        const body = JSON.stringify(postDeleted());
        await post(body);
        await post(body);
        await afterResponseWork();

        expect(deletePostAppState).toHaveBeenCalledTimes(2);
        expect(vi.mocked(deletePostAppState).mock.calls).toEqual([[['r1']], [['r1']]]);
        // The counters are not repeat-safe, and our own delete route already
        // decremented them, so the webhook must never touch them.
        expect(forgetReplyCounters).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/webhooks/antiphony — remote events', () => {
    it.each([
        { type: 'remote.gone', uri: URI },
        { type: 'remote.changed', uri: URI, cid: 'bafyrei' },
        { type: 'remote.recheck_requested', uri: SPACE_URI, space: SPACE_URI },
    ])('acknowledges $type and does nothing', async (event) => {
        const res = await post(JSON.stringify({ ...event, originAppId: 'vox-pop', occurredAt: now() }));
        await afterResponseWork();

        expect(res.status).toBe(202);
        expect(runReplyEnrichment).not.toHaveBeenCalled();
        expect(deletePostAppState).not.toHaveBeenCalled();
        expect(replyAppEnrichmentService.get).not.toHaveBeenCalled();
    });
});
