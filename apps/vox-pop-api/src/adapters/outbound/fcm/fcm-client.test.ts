import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resetAccessTokenCache } from '../../../lib/google-access-token.js';

/**
 * FCM HTTP v1 transport.
 *
 * `fetch` is stubbed rather than the module under test's collaborators, because
 * the whole point of this file is the wire format: the endpoint URL, the bearer
 * header, the per-token fan-out, and the shape of Google's error envelope. A
 * suite that mocked a client would assert none of them.
 *
 * `jose` is real here — signing an RS256 assertion with WebCrypto is exactly the
 * thing that has to work on workerd, so a mock would remove the only part worth
 * proving.
 */

// A throwaway RS256 key, generated for this suite. Not a credential.
const testKey = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
);
const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', testKey.privateKey));
const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8)).replace(/(.{64})/g, '$1\n')}\n-----END PRIVATE KEY-----\n`;

const SERVICE_ACCOUNT = JSON.stringify({
    client_email: 'bff@vox-pop-simple.iam.gserviceaccount.com',
    private_key: pem,
    project_id: 'vox-pop-simple',
    token_uri: 'https://oauth2.googleapis.com/token',
});

const { sendEach } = await import('./fcm-client.js');

const fetchMock = vi.fn();

/** A successful token exchange, for the calls that are not the subject. */
function tokenResponse() {
    return new Response(JSON.stringify({ access_token: 'ya29.test', expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
    });
}

/** Google's error envelope, with the FCM-specific code where FCM puts it. */
function fcmError(status: number, gRpcStatus: string, errorCode?: string) {
    return new Response(
        JSON.stringify({
            error: {
                code: status,
                status: gRpcStatus,
                message: 'nope',
                details: errorCode
                    ? [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode }]
                    : [],
            },
        }),
        { status },
    );
}

beforeEach(() => {
    resetAccessTokenCache();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    process.env.ADMIN_SERVICE_ACCOUNT_JSON = SERVICE_ACCOUNT;
});

afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.ADMIN_SERVICE_ACCOUNT_JSON;
});

describe('sendEach', () => {
    it('does not call out at all for an empty token list', async () => {
        expect(await sendEach([], {})).toEqual([]);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('POSTs to the project-scoped v1 endpoint with the minted bearer token', async () => {
        fetchMock.mockResolvedValueOnce(tokenResponse()).mockResolvedValueOnce(new Response('{}', { status: 200 }));

        await sendEach(['tok-a'], { notification: { title: 'hi' } });

        const [url, init] = fetchMock.mock.calls[1]!;
        // The project id comes from the service-account key, not a second env
        // var — one source for the fact, so there is nothing to disagree with.
        expect(url).toBe('https://fcm.googleapis.com/v1/projects/vox-pop-simple/messages:send');
        expect(init.headers.authorization).toBe('Bearer ya29.test');
        expect(JSON.parse(init.body)).toEqual({
            message: { notification: { title: 'hi' }, token: 'tok-a' },
        });
    });

    it('mints the access token once for a fan-out, not once per token', async () => {
        fetchMock
            .mockResolvedValueOnce(tokenResponse())
            .mockResolvedValue(new Response('{}', { status: 200 }));

        await sendEach(['a', 'b', 'c'], {});

        const tokenCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('oauth2'));
        expect(tokenCalls).toHaveLength(1);
        expect(fetchMock).toHaveBeenCalledTimes(4); // 1 mint + 3 sends
    });

    it('returns results positionally, so a failure maps back to its token', async () => {
        fetchMock
            .mockResolvedValueOnce(tokenResponse())
            .mockResolvedValueOnce(new Response('{}', { status: 200 }))
            .mockResolvedValueOnce(fcmError(404, 'NOT_FOUND', 'UNREGISTERED'))
            .mockResolvedValueOnce(new Response('{}', { status: 200 }));

        const results = await sendEach(['good', 'dead', 'good-2'], {});

        expect(results.map((r) => r.success)).toEqual([true, false, true]);
    });

    it('extracts the FCM errorCode from details, not the generic gRPC status', async () => {
        // Both SENDER_ID_MISMATCH and UNREGISTERED surface as a 404/NOT_FOUND.
        // Only one of them means the token is dead, so reading `error.status`
        // would conflate a dead device with a misconfigured project.
        fetchMock
            .mockResolvedValueOnce(tokenResponse())
            .mockResolvedValueOnce(fcmError(404, 'NOT_FOUND', 'SENDER_ID_MISMATCH'));

        const [result] = await sendEach(['tok'], {});

        expect(result).toMatchObject({ success: false, errorCode: 'SENDER_ID_MISMATCH', status: 404 });
    });

    it('falls back to the gRPC status when there is no FcmError detail', async () => {
        fetchMock
            .mockResolvedValueOnce(tokenResponse())
            .mockResolvedValueOnce(fcmError(400, 'INVALID_ARGUMENT'));

        const [result] = await sendEach(['tok'], {});

        expect(result).toMatchObject({ errorCode: 'INVALID_ARGUMENT' });
    });

    it('folds a rejected fetch into a result rather than throwing', async () => {
        // One dead socket must not lose the other devices' outcomes.
        fetchMock
            .mockResolvedValueOnce(tokenResponse())
            .mockRejectedValueOnce(new Error('ECONNRESET'))
            .mockResolvedValueOnce(new Response('{}', { status: 200 }));

        const results = await sendEach(['tok-a', 'tok-b'], {});

        expect(results[0]).toMatchObject({ success: false, status: 0, message: 'ECONNRESET' });
        expect(results[1]).toEqual({ success: true });
    });

    it('signs the token request as an RFC 7523 jwt-bearer assertion', async () => {
        fetchMock.mockResolvedValueOnce(tokenResponse()).mockResolvedValueOnce(new Response('{}', { status: 200 }));

        await sendEach(['tok'], {});

        const [url, init] = fetchMock.mock.calls[0]!;
        expect(url).toBe('https://oauth2.googleapis.com/token');
        const body = new URLSearchParams(init.body as string);
        expect(body.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');

        // The assertion is a real RS256 JWT scoped to FCM — decode the payload
        // rather than trust that something JWT-shaped was sent.
        const claims = JSON.parse(atob(body.get('assertion')!.split('.')[1]!));
        expect(claims.scope).toBe('https://www.googleapis.com/auth/firebase.messaging');
        expect(claims.iss).toBe('bff@vox-pop-simple.iam.gserviceaccount.com');
        expect(claims.aud).toBe('https://oauth2.googleapis.com/token');
    });

    it('reuses a cached access token across separate calls', async () => {
        fetchMock
            .mockResolvedValueOnce(tokenResponse())
            .mockResolvedValue(new Response('{}', { status: 200 }));

        await sendEach(['a'], {});
        await sendEach(['b'], {});

        const tokenCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('oauth2'));
        expect(tokenCalls).toHaveLength(1);
    });

    it('surfaces a failed token exchange rather than sending unauthenticated', async () => {
        fetchMock.mockResolvedValueOnce(new Response('{"error":"invalid_grant"}', { status: 400 }));

        await expect(sendEach(['tok'], {})).rejects.toThrow(/Google token exchange failed \(400\)/);
    });

    it('refuses to send when no service account is configured', async () => {
        delete process.env.ADMIN_SERVICE_ACCOUNT_JSON;

        await expect(sendEach(['tok'], {})).rejects.toThrow(/ADMIN_SERVICE_ACCOUNT_JSON is not set/);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('never quotes the key material when the JSON is malformed', async () => {
        process.env.ADMIN_SERVICE_ACCOUNT_JSON = '{not json, -----BEGIN PRIVATE KEY-----secret';

        await expect(sendEach(['tok'], {})).rejects.toThrow(
            /ADMIN_SERVICE_ACCOUNT_JSON is not valid JSON/,
        );
        await expect(sendEach(['tok'], {})).rejects.not.toThrow(/BEGIN PRIVATE KEY/);
    });
});
