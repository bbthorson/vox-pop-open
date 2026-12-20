// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeBff } from '@/test/atproto-flow';

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/config/app', () => ({
    APP_CONFIG: { BASE_URL: 'https://voxpop.app', PUBLIC_BASE_URL: 'https://voxpop.audio', NAME: 'Vox Pop' },
}));
vi.mock('@vox-pop/bff-client/logger', () => ({
    default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { bffAuthStore, canonicalRequest, getAtprotoAuth, onSignIn, resolveAtprotoBaseUrl } from './auth';

beforeEach(() => {
    vi.stubEnv('VOXPOP_API_BASE_URL', 'http://bff.test/');
    vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', 'test-system-token');
    vi.stubEnv('SESSION_ENCRYPTION_KEY', 'test-session-encryption-key-of-some-length');
});

describe('bffAuthStore', () => {
    it('keeps opaque values under the BFF state endpoint, with the system token', async () => {
        const bff = fakeBff();
        const store = bffAuthStore();

        expect(await store.get('state:abc')).toBeUndefined();
        await store.set('state:abc', 'v1.sealed.value', 3600);
        expect(await store.get('state:abc')).toBe('v1.sealed.value');
        await store.delete('state:abc');
        expect(await store.get('state:abc')).toBeUndefined();

        const put = bff.calls.find((call) => call.method === 'PUT');
        expect(put?.url).toBe('http://bff.test/api/v1/system/atproto-state/state%3Aabc');
        expect(put?.body).toEqual({ state: 'v1.sealed.value', ttlSeconds: 3600 });
        const [, init] = vi.mocked(fetch).mock.calls[0] ?? [];
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-system-token');
    });

    it('throws on a failed write, so the library fails the sign-in rather than losing it', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
        await expect(bffAuthStore().set('state:x', 'v', 60)).rejects.toThrow(/PUT failed: 503/);
    });

    it('reads a value that is not a string as missing', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => new Response(JSON.stringify({ success: true, data: { state: { not: 'sealed' } } }))),
        );
        expect(await bffAuthStore().get('state:x')).toBeUndefined();
    });
});

describe('resolveAtprotoBaseUrl', () => {
    const req = (host: string) => ({ headers: new Headers({ host }) });

    it('falls back to the dashboard origin while ADMIN_HOST is unset', () => {
        // One origin, whatever Host claims.
        expect(resolveAtprotoBaseUrl(req('admin.voxpop.audio'))).toBe('https://voxpop.app');
    });

    it('resolves the console origin on the admin host, and every other host to the dashboard', () => {
        vi.stubEnv('ADMIN_HOST', 'admin.voxpop.audio');
        expect(resolveAtprotoBaseUrl(req('admin.voxpop.audio'))).toBe('https://admin.voxpop.audio');
        expect(resolveAtprotoBaseUrl(req('inbox.voxpop.audio'))).toBe('https://voxpop.app');
    });

    it('ignores the port and case in Host, and not a lookalike', () => {
        // `Host` carries a port in local dev and arbitrary case on the wire;
        // neither should decide which OAuth client authorizes.
        vi.stubEnv('ADMIN_HOST', 'admin.voxpop.audio');
        expect(resolveAtprotoBaseUrl(req('ADMIN.VoxPop.Audio:443'))).toBe('https://admin.voxpop.audio');
        expect(resolveAtprotoBaseUrl(req('admin.voxpop.audio.evil.test'))).toBe('https://voxpop.app');
    });
});

describe('canonicalRequest', () => {
    it('pins any other Host to the dashboard origin, keeping path, query and cookies', () => {
        const req = new Request('https://spoofed.example/api/v1/atproto/callback?code=1', {
            headers: { cookie: 'bsky_auth_nonce=n' },
        });
        const out = canonicalRequest(req);
        expect(out.url).toBe('https://voxpop.app/api/v1/atproto/callback?code=1');
        expect(out.headers.get('cookie')).toBe('bsky_auth_nonce=n');
    });

    it('keeps the admin console as its own client', () => {
        vi.stubEnv('ADMIN_HOST', 'admin.voxpop.audio');
        const req = new Request('https://admin.voxpop.audio/api/v1/atproto/callback', {
            headers: { host: 'admin.voxpop.audio' },
        });
        expect(new URL(canonicalRequest(req).url).origin).toBe('https://admin.voxpop.audio');
        expect(getAtprotoAuth().clientMetadata('https://admin.voxpop.audio').client_name).toBe('Vox Pop Admin');
    });

    it('leaves a request already on the dashboard origin alone', () => {
        const req = new Request('https://voxpop.app/api/v1/atproto/client-metadata.json');
        expect(canonicalRequest(req)).toBe(req);
    });
});

describe('onSignIn', () => {
    it('refuses a flow it did not start, rather than signing anyone in', async () => {
        const bff = fakeBff();
        const res = await onSignIn({
            user: { did: 'did:plc:abc', signedInAt: 't' },
            request: new Request('https://voxpop.app/api/v1/atproto/callback'),
            flow: { callbackPath: '/callback', context: { mode: 'connect' } },
            keptSession: false,
        });
        expect(res.headers.get('location')).toBe('https://voxpop.app/login?error=atproto_unknown_mode');
        expect(bff.calls).toHaveLength(0);
    });

    it('redirects back with atmosphere_posting=connected when keptSession is true and DID matches', async () => {
        const res = await onSignIn({
            user: { did: 'did:plc:abc', signedInAt: 't' },
            request: new Request('https://voxpop.app/api/v1/atproto/callback'),
            flow: {
                callbackPath: '/callback',
                context: { mode: 'connect-posting', did: 'did:plc:abc', returnTo: '/settings/account' },
            },
            keptSession: true,
        });
        expect(res.headers.get('location')).toBe(
            'https://voxpop.app/settings/account?atmosphere_posting=connected',
        );
    });

    it('redirects back with atmosphere_posting=unsupported when keptSession is false', async () => {
        const res = await onSignIn({
            user: { did: 'did:plc:abc', signedInAt: 't' },
            request: new Request('https://voxpop.app/api/v1/atproto/callback'),
            flow: {
                callbackPath: '/callback',
                context: { mode: 'connect-posting', did: 'did:plc:abc', returnTo: '/prompts?tab=1' },
            },
            keptSession: false,
        });
        expect(res.headers.get('location')).toBe(
            'https://voxpop.app/prompts?tab=1&atmosphere_posting=unsupported',
        );
    });

    it('rejects connect-posting when the authenticated DID does not match the signed-in account', async () => {
        const res = await onSignIn({
            user: { did: 'did:plc:other', signedInAt: 't' },
            request: new Request('https://voxpop.app/api/v1/atproto/callback'),
            flow: {
                callbackPath: '/callback',
                context: { mode: 'connect-posting', did: 'did:plc:abc', returnTo: '/settings/account' },
            },
            keptSession: false,
        });
        expect(res.headers.get('location')).toBe(
            'https://voxpop.app/settings/account?atmosphere_posting=account_mismatch',
        );
    });
});
