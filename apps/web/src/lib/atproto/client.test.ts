import { describe, it, expect, vi } from 'vitest';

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

import { atprotoRedirectUris, buildAtprotoClientMetadata } from './client';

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
