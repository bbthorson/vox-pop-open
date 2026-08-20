import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resetR2Client } from '../../../lib/r2.js';

/**
 * R2-wired `StagedAudioStore`.
 *
 * `fetch` is stubbed, not `aws4fetch` — the signature is the part that has to be
 * right, and a mocked signer would assert nothing about it. What these tests can
 * check without a live bucket is everything up to the wire: the URL, the method,
 * the body, that a real `Authorization: AWS4-HMAC-SHA256` header was produced,
 * and how each response code is interpreted.
 *
 * The response *interpretation* is the substance here. All three methods are one
 * request each; the decisions are what a 404 means on read versus on delete, and
 * that a failed write is loud rather than silent.
 */

const fetchMock = vi.fn();
const { r2StagedAudioStore } = await import('./staged-audio-store.js');

beforeEach(() => {
    resetR2Client();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    process.env.R2_ACCOUNT_ID = 'acct123';
    process.env.R2_ACCESS_KEY_ID = 'ak';
    process.env.R2_SECRET_ACCESS_KEY = 'sk';
    delete process.env.R2_STAGED_AUDIO_BUCKET;
});

afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_STAGED_AUDIO_BUCKET']) {
        delete process.env[k];
    }
});

/** The single Request aws4fetch handed to `fetch`. */
function sentRequest(): Request {
    return fetchMock.mock.calls[0]![0] as Request;
}

describe('r2StagedAudioStore.save', () => {
    it('PUTs the bytes to the account-scoped S3 endpoint, signed', async () => {
        fetchMock.mockResolvedValue(new Response('', { status: 200 }));

        await r2StagedAudioStore.save('pending/abc.webm', new Uint8Array([1, 2, 3]), 'audio/webm');

        const req = sentRequest();
        expect(req.url).toBe('https://acct123.r2.cloudflarestorage.com/vox-pop-staged-audio/pending/abc.webm');
        expect(req.method).toBe('PUT');
        expect(req.headers.get('content-type')).toBe('audio/webm');
        // A real SigV4 signature, not a placeholder.
        expect(req.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=ak\//);
        // UNSIGNED-PAYLOAD is aws4fetch's default over HTTPS and is what R2
        // accepts; the bytes are protected by TLS, not by the signature.
        expect(req.headers.get('x-amz-content-sha256')).toBe('UNSIGNED-PAYLOAD');
    });

    it('signs with region `auto`, which R2 requires', async () => {
        fetchMock.mockResolvedValue(new Response('', { status: 200 }));

        await r2StagedAudioStore.save('pending/a.webm', new Uint8Array([1]), 'audio/webm');

        // Signing against us-east-1 produces a valid-looking request that R2
        // rejects with SignatureDoesNotMatch — a confusing way to find this out.
        expect(sentRequest().headers.get('authorization')).toContain('/auto/s3/aws4_request');
    });

    it('throws with the status and body when the write fails', async () => {
        fetchMock.mockResolvedValue(
            new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403, statusText: 'Forbidden' }),
        );

        await expect(
            r2StagedAudioStore.save('pending/x.webm', new Uint8Array([1]), 'audio/webm'),
        ).rejects.toThrow(/staged audio write failed for pending\/x\.webm — 403 Forbidden: .*AccessDenied/);
    });

    it('honours R2_STAGED_AUDIO_BUCKET when set', async () => {
        process.env.R2_STAGED_AUDIO_BUCKET = 'staging-bucket';
        fetchMock.mockResolvedValue(new Response('', { status: 200 }));

        await r2StagedAudioStore.save('pending/a.webm', new Uint8Array([1]), 'audio/webm');

        expect(sentRequest().url).toContain('/staging-bucket/pending/a.webm');
    });
});

describe('r2StagedAudioStore.read', () => {
    it('returns the bytes as a Uint8Array over a plain ArrayBuffer', async () => {
        fetchMock.mockResolvedValue(new Response(new Uint8Array([7, 8, 9]), { status: 200 }));

        const bytes = await r2StagedAudioStore.read('pending/x.webm');

        // The caller hands this straight to `new Blob([…])`, which a
        // SharedArrayBuffer-backed view is not assignable to.
        expect(bytes).toBeInstanceOf(Uint8Array);
        expect(bytes.buffer).toBeInstanceOf(ArrayBuffer);
        expect(Array.from(bytes)).toEqual([7, 8, 9]);
    });

    it('THROWS on a missing object rather than returning empty bytes', async () => {
        // The port says `read` rejects when the object is absent, and the caller
        // turns that into "this recording expired". Zero-length bytes would sail
        // through and create a silent, empty reply instead.
        fetchMock.mockResolvedValue(new Response('', { status: 404, statusText: 'Not Found' }));

        await expect(r2StagedAudioStore.read('pending/gone.webm')).rejects.toThrow(
            /staged audio read failed for pending\/gone\.webm — 404/,
        );
    });
});

describe('r2StagedAudioStore.delete', () => {
    it('DELETEs the object', async () => {
        fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

        await r2StagedAudioStore.delete('pending/x.webm');

        expect(sentRequest().method).toBe('DELETE');
    });

    it('treats a missing object as success, per the port contract', async () => {
        // Cleanup runs AFTER a successful bind. Raising here would turn a no-op
        // into a logged failure on a path that already did its job.
        fetchMock.mockResolvedValue(new Response('', { status: 404 }));

        await expect(r2StagedAudioStore.delete('pending/gone.webm')).resolves.toBeUndefined();
    });

    it('still raises on a real delete failure, after a bounded number of retries', async () => {
        fetchMock.mockResolvedValue(new Response('', { status: 500, statusText: 'Internal Server Error' }));

        await expect(r2StagedAudioStore.delete('pending/x.webm')).rejects.toThrow(
            /staged audio delete failed/,
        );

        // aws4fetch retries 5xx and 429 itself, and its DEFAULT is ten times
        // with exponential backoff — up to ~25s on the last sleep alone, and ten
        // of the Worker's subrequests. `lib/r2.ts` pins it to 2, so this is
        // 1 attempt + 2 retries. This assertion is the control on that: without
        // it the default silently returns the day someone touches the client.
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });
});

describe('configuration', () => {
    it('names the missing variables when R2 is not configured', async () => {
        delete process.env.R2_ACCESS_KEY_ID;
        delete process.env.R2_SECRET_ACCESS_KEY;

        await expect(
            r2StagedAudioStore.save('pending/a.webm', new Uint8Array([1]), 'audio/webm'),
        ).rejects.toThrow(/missing R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY/);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('never quotes the secret when a value is blank', async () => {
        process.env.R2_SECRET_ACCESS_KEY = '   ';

        await expect(
            r2StagedAudioStore.save('pending/a.webm', new Uint8Array([1]), 'audio/webm'),
        ).rejects.toThrow(/R2_SECRET_ACCESS_KEY is set but empty/);
    });
});

describe('key encoding', () => {
    it('encodes each path segment separately, so `/` stays a separator', async () => {
        fetchMock.mockResolvedValue(new Response('', { status: 200 }));

        await r2StagedAudioStore.save('pending/a b+c.webm', new Uint8Array([1]), 'audio/webm');

        // encodeURIComponent over the whole key would escape the slashes and
        // address one object whose *name* contains them — a different object.
        // SigV4 signs the encoded path, so the mistake fails the signature
        // rather than 404ing.
        expect(sentRequest().url).toBe(
            'https://acct123.r2.cloudflarestorage.com/vox-pop-staged-audio/pending/a%20b%2Bc.webm',
        );
    });
});
