import { describe, it, expect, vi, afterEach } from 'vitest';

/**
 * Tests for the OAuth client metadata builder.
 *
 * The loopback profile is the interesting half: it has no hosted document, so
 * the `client_id` *is* the metadata, and the registered redirect URIs travel as
 * repeated `redirect_uri` query parameters. Getting that encoding wrong fails
 * at the PDS during consent, which is the slowest possible place to find out.
 */

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/config/app', () => ({
    APP_CONFIG: { BASE_URL: 'http://localhost:3000', NAME: 'VoxPop' },
}));
vi.mock('@vox-pop/bff-client/logger', () => ({
    default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    correlationId: () => 'test-req-id',
}));

import { atprotoRedirectUris, buildAtprotoClientMetadata, resolveAtprotoBaseUrl } from './client';

afterEach(() => {
    delete process.env.ADMIN_HOST;
});

describe('atprotoRedirectUris', () => {
    it('rewrites a localhost base to the loopback IP', () => {
        // RFC 8252 §8.3: redirect targets must use the literal loopback IP.
        // `localhost` is accepted in the client_id but not as a redirect URI.
        expect(atprotoRedirectUris('http://localhost:3000')).toEqual([
            'http://127.0.0.1:3000/api/v1/atproto/callback',
            'http://127.0.0.1:3000/api/v1/atproto/callback/mobile',
        ]);
    });

    it('keeps an https origin as-is', () => {
        expect(atprotoRedirectUris('https://voxpop.app')).toEqual([
            'https://voxpop.app/api/v1/atproto/callback',
            'https://voxpop.app/api/v1/atproto/callback/mobile',
        ]);
    });

    it('rejects a base URL that is neither loopback nor https', () => {
        // Narrowed via the library's own schema, so this fails at construction
        // rather than being refused later by the PDS.
        expect(() => atprotoRedirectUris('http://voxpop.app')).toThrow();
    });
});

describe('buildAtprotoClientMetadata', () => {
    it('encodes both redirect URIs into a loopback client_id', () => {
        const metadata = buildAtprotoClientMetadata('http://localhost:3000');
        const clientId = new URL(metadata.client_id);

        expect(clientId.origin).toBe('http://localhost');
        // A repeated query parameter, not a JSON array — the development
        // profile has no document to put an array in.
        expect(clientId.searchParams.getAll('redirect_uri')).toEqual([
            'http://127.0.0.1:3000/api/v1/atproto/callback',
            'http://127.0.0.1:3000/api/v1/atproto/callback/mobile',
        ]);
        expect(clientId.searchParams.get('scope')).toBe('atproto');
    });

    it('points client_id at the hosted document off loopback', () => {
        const metadata = buildAtprotoClientMetadata('https://voxpop.app');

        expect(metadata.client_id).toBe('https://voxpop.app/api/v1/atproto/client-metadata.json');
        expect(metadata.client_uri).toBe('https://voxpop.app');
    });

    it('keeps redirect_uris and the client_id in agreement on loopback', () => {
        // The bug this guards: the served metadata and the authorizing client
        // were two separate literals, so adding a redirect URI could update one
        // and not the other. Both now come from the same builder.
        const metadata = buildAtprotoClientMetadata('http://localhost:3000');
        const fromClientId = new URL(metadata.client_id).searchParams.getAll('redirect_uri');

        expect(fromClientId).toEqual(metadata.redirect_uris);
    });
});

/**
 * Origin resolution for the operator-console split (`specs/admin-dashboard.md`
 * § 4). One Worker, two hostnames, and in AT Proto OAuth the client id *is* the
 * metadata URL — so which origin a request arrived on decides which OAuth
 * client runs its ceremony.
 */
describe('resolveAtprotoBaseUrl', () => {
    const req = (host: string) => ({ headers: new Headers({ host }) });

    it('falls back to the dashboard origin while ADMIN_HOST is unset', () => {
        // The sanctioned interim: one origin, whatever Host claims.
        expect(resolveAtprotoBaseUrl(req('admin.voxpop.audio'))).toBe('http://localhost:3000');
    });

    it('resolves the console origin on the admin host', () => {
        process.env.ADMIN_HOST = 'admin.voxpop.audio';

        expect(resolveAtprotoBaseUrl(req('admin.voxpop.audio'))).toBe('https://admin.voxpop.audio');
    });

    it('leaves every other host on the dashboard origin', () => {
        process.env.ADMIN_HOST = 'admin.voxpop.audio';

        expect(resolveAtprotoBaseUrl(req('inbox.voxpop.audio'))).toBe('http://localhost:3000');
    });

    it('ignores the port and case in Host', () => {
        // `Host` carries a port in local dev and arbitrary case on the wire;
        // neither should decide which OAuth client authorizes.
        process.env.ADMIN_HOST = 'admin.voxpop.audio';

        expect(resolveAtprotoBaseUrl(req('ADMIN.VoxPop.Audio:443'))).toBe(
            'https://admin.voxpop.audio',
        );
    });

    it('does not treat a lookalike host as the console', () => {
        process.env.ADMIN_HOST = 'admin.voxpop.audio';

        expect(resolveAtprotoBaseUrl(req('admin.voxpop.audio.evil.test'))).toBe(
            'http://localhost:3000',
        );
    });
});

describe('buildAtprotoClientMetadata on the console origin', () => {
    it('names the admin client distinctly for the consent screen', () => {
        process.env.ADMIN_HOST = 'admin.voxpop.audio';

        expect(buildAtprotoClientMetadata('https://admin.voxpop.audio').client_name).toBe(
            'VoxPop Admin',
        );
        expect(buildAtprotoClientMetadata('https://inbox.voxpop.audio').client_name).toBe('VoxPop');
    });
});
