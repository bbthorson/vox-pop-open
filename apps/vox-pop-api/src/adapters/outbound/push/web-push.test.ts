import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { sendWebPush, WEB_PUSH_GONE } from './web-push.js';

/**
 * Runs the real encryption and VAPID signing (WebCrypto, as on workerd) against a
 * subscription whose keys are generated here, and stubs only the network. That
 * is the point: it proves the library works in this runtime, not just that we
 * call it.
 */

function vapidPair() {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = privateKey.export({ format: 'jwk' });
    const publicKey = Buffer.concat([Buffer.from([0x04]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]);
    return { publicKey: publicKey.toString('base64url'), privateKey: jwk.d! };
}

function subscription(endpoint = 'https://push.example/abc') {
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = publicKey.export({ format: 'jwk' });
    const p256dh = Buffer.concat([Buffer.from([0x04]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]);
    return { endpoint, keys: { p256dh: p256dh.toString('base64url'), auth: randomBytes(16).toString('base64url') } };
}

const message = { title: 'New reply from Alice', body: 'Reply to your prompt', url: 'https://x/y', postId: 'p1' };

function configure() {
    const vapid = vapidPair();
    vi.stubEnv('VAPID_PUBLIC_KEY', vapid.publicKey);
    vi.stubEnv('VAPID_PRIVATE_KEY', vapid.privateKey);
    vi.stubEnv('VAPID_SUBJECT', 'mailto:ops@voxpop.audio');
    return vapid;
}

describe('sendWebPush', () => {
    it('encrypts to the subscription and signs with VAPID', async () => {
        const vapid = configure();
        const fetchMock = vi.fn(async () => new Response(null, { status: 201 }));
        vi.stubGlobal('fetch', fetchMock);

        const results = await sendWebPush([subscription()], message);

        expect(results).toEqual([{ success: true }]);
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe('https://push.example/abc');
        // Never followed: a redirect would carry the signed request off the
        // allowlist. `manual`, because workerd throws on `redirect: 'error'`.
        expect(init.redirect).toBe('manual');
        const headers = new Headers(init.headers);
        expect(headers.get('content-encoding')).toBe('aes128gcm');
        expect(headers.get('authorization')).toMatch(new RegExp(`^vapid t=\\S+, k=${vapid.publicKey}$`));
        // The body is ciphertext, not the JSON.
        expect(Buffer.from(init.body as Uint8Array).toString('utf8')).not.toContain('New reply');
    });

    it('returns positional results and maps push-service statuses to error codes', async () => {
        configure();
        // Keyed by endpoint: the sends run concurrently, so call order is not result order.
        const statusByEndpoint: Record<string, number> = {
            'https://push.example/a': 201,
            'https://push.example/b': 410,
            'https://push.example/c': 503,
        };
        vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(null, { status: statusByEndpoint[url]! })));

        const results = await sendWebPush(
            [subscription('https://push.example/a'), subscription('https://push.example/b'), subscription('https://push.example/c')],
            message,
        );

        expect(results.map((r) => (r.success ? 'ok' : r.errorCode))).toEqual(['ok', '410', '503']);
        expect(WEB_PUSH_GONE.has('410')).toBe(true);
        expect(WEB_PUSH_GONE.has('503')).toBe(false);
    });

    it('refuses a redirect without following it or pruning the subscription', async () => {
        configure();
        const fetchMock = vi.fn(
            async () => new Response(null, { status: 307, headers: { location: 'https://elsewhere.example/x' } }),
        );
        vi.stubGlobal('fetch', fetchMock);

        const [result] = await sendWebPush([subscription()], message);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ success: false, errorCode: '307' });
        expect(WEB_PUSH_GONE.has('307')).toBe(false);
    });

    it('is off, without throwing or pruning, when VAPID config is incomplete', async () => {
        vi.stubEnv('VAPID_PUBLIC_KEY', 'x');
        vi.stubEnv('VAPID_PRIVATE_KEY', '');
        vi.stubEnv('VAPID_SUBJECT', 'mailto:ops@voxpop.audio');
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        const results = await sendWebPush([subscription()], message);

        expect(results).toEqual([{ success: false, errorCode: 'not_configured', message: 'Web push is not configured' }]);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('folds a rejected request, and a non-https endpoint, into failed results', async () => {
        configure();
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('reset'); }));
        const [networkFail] = await sendWebPush([subscription()], message);
        expect(networkFail).toMatchObject({ success: false, errorCode: null });

        const [insecure] = await sendWebPush([subscription('http://push.example/abc')], message);
        expect(insecure).toMatchObject({ success: false, errorCode: null });
    });
});
