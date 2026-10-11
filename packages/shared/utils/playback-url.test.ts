import { describe, expect, it } from 'vitest';
import { isSignedPlaybackUrl, playbackUrlExpiresAt } from './playback-url';

const BASE = 'https://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2Fbafkrei';

describe('playbackUrlExpiresAt', () => {
    it('reads exp off a signed URL', () => {
        expect(playbackUrlExpiresAt(`${BASE}&exp=1760000000&sig=abc`)?.toISOString()).toBe(
            new Date(1760000000 * 1000).toISOString(),
        );
    });

    it('is null for an unsigned URL', () => {
        expect(playbackUrlExpiresAt(BASE)).toBeNull();
    });

    it('is null when only one half of the signature is present', () => {
        expect(playbackUrlExpiresAt(`${BASE}&exp=1760000000`)).toBeNull();
        expect(playbackUrlExpiresAt(`${BASE}&sig=abc`)).toBeNull();
    });

    it('is null for a malformed exp or URL', () => {
        expect(playbackUrlExpiresAt(`${BASE}&exp=soon&sig=abc`)).toBeNull();
        expect(playbackUrlExpiresAt('not a url')).toBeNull();
    });
});

describe('isSignedPlaybackUrl', () => {
    it('tells signed from unsigned', () => {
        expect(isSignedPlaybackUrl(`${BASE}&exp=1760000000&sig=abc`)).toBe(true);
        expect(isSignedPlaybackUrl(BASE)).toBe(false);
    });
});
