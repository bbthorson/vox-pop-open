import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { resetAntiphonyWebhookKeyCache } from '../../../lib/antiphony-webhook-verify.js';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function encodeBase58Btc(bytes: Uint8Array): string {
    const digits = [0];
    for (const byte of bytes) {
        let carry = byte;
        for (let j = 0; j < digits.length; j++) {
            carry += digits[j] << 8;
            digits[j] = carry % 58;
            carry = (carry / 58) | 0;
        }
        while (carry > 0) {
            digits.push(carry % 58);
            carry = (carry / 58) | 0;
        }
    }
    let out = 'z';
    for (let i = 0; i < bytes.length && bytes[i] === 0; i++) out += '1';
    for (let i = digits.length - 1; i >= 0; i--) out += BASE58_ALPHABET[digits[i]];
    return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function multikeyFromPublicKey(publicKey: CryptoKey): Promise<string> {
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', publicKey));
    const multicodec = new Uint8Array(35);
    multicodec[0] = 0x80;
    multicodec[1] = 0x24;
    multicodec[2] = (raw[64] & 1) === 0 ? 0x02 : 0x03;
    multicodec.set(raw.subarray(1, 33), 3);
    return encodeBase58Btc(multicodec);
}

vi.mock('../../../lib/reply-enrichment.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/reply-enrichment.js')>()),
    runReplyEnrichment: vi.fn(),
}));

vi.mock('../../../lib/ports/bindings.js', async (orig) => {
    const actual = await orig<typeof import('../../../lib/ports/bindings.js')>();
    return {
        ...actual,
        deletePostAppState: vi.fn(async () => undefined),
        deleteOrgRemoteReply: vi.fn(async () => undefined),
        getOrgRemoteRepliesByUris: vi.fn(async () => new Map()),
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
const { deleteOrgRemoteReply, deletePostAppState, forgetReplyCounters, getOrgRemoteRepliesByUris, replyAppEnrichmentService } = await import('../../../lib/ports/bindings.js');
const { runAfterResponse } = await import('../../../lib/after-response.js');

const PATH = '/api/v1/webhooks/antiphony';
const URI = 'at://did:plc:author/dev.antiphony.audio.post/r1';
const SPACE_URI = 'at:space/did:plc:org/audio.voxpop.space.replies/p1';

const REMOTE_URI = `${SPACE_URI}/did:plc:org/dev.antiphony.audio.post/r9`;
const remoteReply = () =>
    new Map([
        [
            REMOTE_URI,
            {
                postId: 'r9',
                orgId: 'org-1',
                promptPostId: 'p1',
                groupDid: 'did:plc:org',
                spaceUri: SPACE_URI,
                remoteUri: REMOTE_URI,
                remoteCid: 'bafyr9',
                authorUid: 'u-listener',
                createdAt: new Date(),
            },
        ],
    ]);

let keypair: CryptoKeyPair;
let otherKeypair: CryptoKeyPair;
let publicMultikey: string;

beforeAll(async () => {
    keypair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    otherKeypair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    publicMultikey = await multikeyFromPublicKey(keypair.publicKey);
});

async function sign(body: string, priv = keypair.privateKey): Promise<string> {
    const sig = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        priv,
        new TextEncoder().encode(body),
    );
    return `es256=${bytesToBase64Url(new Uint8Array(sig))}`;
}

/** POST a raw body, signed with the real P-256 key unless `signature` says otherwise. */
async function post(body: string, opts: { signature?: string | null } = {}) {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'X-Antiphony-Event-Id': 'evt-1' };
    const signature = opts.signature === undefined ? await sign(body) : opts.signature;
    if (signature !== null) headers['X-Antiphony-Signature'] = signature;
    return app().request(PATH, { method: 'POST', headers, body });
}

const now = () => new Date().toISOString();

const stageSettled = (over: Record<string, unknown> = {}) => ({
    type: 'stage.settled',
    postId: 'r1',
    uri: URI,
    originAppId: 'did:web:did.voxpop.audio',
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
    originAppId: 'did:web:did.voxpop.audio',
    occurredAt: now(),
    ...over,
});

/** Await whatever the route handed to `runAfterResponse`, or nothing if it handed nothing. */
async function afterResponseWork(): Promise<void> {
    await Promise.all(vi.mocked(runAfterResponse).mock.calls.map(([, work]) => work));
}

beforeEach(() => {
    resetAntiphonyWebhookKeyCache();
    vi.stubEnv('ANTIPHONY_SERVICE_PUBLIC_KEY', publicMultikey);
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
        const res = await post(body, { signature: await sign(body, otherKeypair.privateKey) });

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
        const res = await post(JSON.stringify(stageSettled({ postId: 'r2' })), { signature: await sign(signed) });

        expect(res.status).toBe(401);
    });

    it('answers 503 and processes nothing when Antiphony public key cannot be resolved', async () => {
        resetAntiphonyWebhookKeyCache();
        vi.stubEnv('ANTIPHONY_SERVICE_PUBLIC_KEY', 'invalid-key');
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

    it('does nothing for a remote post that is not a reply here', async () => {
        const res = await post(JSON.stringify(stageSettled({ postId: undefined })));
        await afterResponseWork();

        expect(res.status).toBe(202);
        expect(replyAppEnrichmentService.get).not.toHaveBeenCalled();
        expect(runReplyEnrichment).not.toHaveBeenCalled();
    });

    it('enriches a reply on a group host, found by its URI', async () => {
        vi.mocked(getOrgRemoteRepliesByUris).mockResolvedValueOnce(remoteReply());
        vi.mocked(replyAppEnrichmentService.get).mockResolvedValue({ id: 'r9', aiStatus: 'pending' });

        await post(JSON.stringify(stageSettled({ postId: undefined, uri: REMOTE_URI })));
        await afterResponseWork();

        expect(getOrgRemoteRepliesByUris).toHaveBeenCalledWith([REMOTE_URI]);
        expect(runReplyEnrichment).toHaveBeenCalledWith('r9');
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

    it('forgets a reply whose record is gone from the group host', async () => {
        vi.mocked(getOrgRemoteRepliesByUris).mockResolvedValueOnce(remoteReply());

        await post(JSON.stringify({ type: 'remote.gone', uri: REMOTE_URI, originAppId: 'vox-pop', occurredAt: now() }));
        await afterResponseWork();

        expect(deletePostAppState).toHaveBeenCalledWith(['r9']);
        expect(deleteOrgRemoteReply).toHaveBeenCalledWith('r9');
        expect(forgetReplyCounters).not.toHaveBeenCalled();
    });
});
