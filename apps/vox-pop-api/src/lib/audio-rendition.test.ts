import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * Tests for the rendition-provider selection in `lib/audio-rendition.ts`.
 *
 * The validation in `antiphonyRenditionUrl` is the load-bearing part and the
 * reason this file exists. `format` means nothing to `storage.googleapis.com`,
 * which would answer with the webm/opus original — so appending the parameter
 * blindly would serve an unimportable file under an `.mp3` name. That is worse
 * than the honest `original` fallback, because it looks like it worked.
 *
 * Mirrors `apps/telephony/src/lib/config.test.ts`, which asserts the same
 * property for the IVR's copy of this logic (PR #896).
 */

const { antiphonyServesRenditions, antiphonyRenditionUrl, buildRenditionDownloadUrl, getRenditionServiceUrl } =
    await import('./audio-rendition.js');

const ANTIPHONY_PROXY = 'https://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2Fbafkreiabc';
const SIGNED_GCS =
    'https://storage.googleapis.com/antiphony-core.firebasestorage.app/blobs/voxpop/bafkreiabc?X-Goog-Signature=abc';

const FILENAME = 'my-show-prompt-alice.mp3';

const originalEnv = { ...process.env };

beforeEach(() => {
    process.env.AUDIO_RENDITION_FUNCTION_URL = 'https://fn.example/audioRendition';
    delete process.env.ANTIPHONY_RENDITIONS;
});

afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
});

describe('antiphonyServesRenditions', () => {
    it('is off unless the flag is exactly "true"', () => {
        expect(antiphonyServesRenditions()).toBe(false);

        // A half-set flag must not half-cut-over, so every near-miss reads as off.
        for (const value of ['1', 'yes', 'TRUE', 'True', 'false', '']) {
            process.env.ANTIPHONY_RENDITIONS = value;
            expect(antiphonyServesRenditions()).toBe(false);
        }

        process.env.ANTIPHONY_RENDITIONS = 'true';
        expect(antiphonyServesRenditions()).toBe(true);
    });
});

describe('antiphonyRenditionUrl', () => {
    it('appends format to an Antiphony audio-proxy URL', () => {
        const url = antiphonyRenditionUrl(ANTIPHONY_PROXY);
        expect(url).not.toBeNull();
        const parsed = new URL(url!);
        expect(parsed.searchParams.get('format')).toBe('mp3');
        // The blob reference survives untouched — this is an append, not a
        // rewrite, because `AudioEmbedView.url` already IS the proxy URL.
        expect(parsed.searchParams.get('url')).toBe('blobs/voxpop/bafkreiabc');
    });

    it('refuses a signed storage URL', () => {
        // The whole point. GCS ignores `format` and serves the webm original.
        expect(antiphonyRenditionUrl(SIGNED_GCS)).toBeNull();
    });

    it('refuses anything that is not the audio proxy path', () => {
        expect(antiphonyRenditionUrl('https://api.antiphony.dev/api/v1/posts/r1')).toBeNull();
        // Same host, adjacent path — matching the path and not just the origin is
        // what stops a stray URL being decorated with a parameter it ignores.
        expect(antiphonyRenditionUrl('https://api.antiphony.dev/api/v1/audio/upload?url=blobs%2Fx')).toBeNull();
    });

    it('refuses a proxy URL with no blob to derive from', () => {
        expect(antiphonyRenditionUrl('https://api.antiphony.dev/api/v1/audio')).toBeNull();
        expect(antiphonyRenditionUrl('https://api.antiphony.dev/api/v1/audio?url=')).toBeNull();
    });

    it('refuses non-https and unparseable input', () => {
        expect(antiphonyRenditionUrl('http://api.antiphony.dev/api/v1/audio?url=blobs%2Fx')).toBeNull();
        expect(antiphonyRenditionUrl('not a url')).toBeNull();
        expect(antiphonyRenditionUrl('')).toBeNull();
    });

    it('overwrites rather than duplicates an existing format', () => {
        const url = antiphonyRenditionUrl(`${ANTIPHONY_PROXY}&format=wav`);
        expect(new URL(url!).searchParams.getAll('format')).toEqual(['mp3']);
    });
});

describe('buildRenditionDownloadUrl', () => {
    it('uses the standalone service by default', () => {
        expect(buildRenditionDownloadUrl(ANTIPHONY_PROXY, FILENAME)).toBe(
            `https://fn.example/audioRendition?src=${encodeURIComponent(ANTIPHONY_PROXY)}` +
                `&filename=${encodeURIComponent(FILENAME)}`,
        );
    });

    it('prefers Antiphony once the flag is set', () => {
        process.env.ANTIPHONY_RENDITIONS = 'true';
        const url = buildRenditionDownloadUrl(ANTIPHONY_PROXY, FILENAME);
        expect(url).toContain('api.antiphony.dev');
        expect(url).toContain('format=mp3');
        // Antiphony sets no `Content-Disposition`, so there is no filename to
        // send it — the BFF's media route owns that header now.
        expect(url).not.toContain('filename');
    });

    it('falls THROUGH to the old service for a source Antiphony cannot serve', () => {
        // Not null: an older record carrying a signed storage URL is exactly when
        // the old service is still worth asking, and it is still deployed.
        process.env.ANTIPHONY_RENDITIONS = 'true';
        const url = buildRenditionDownloadUrl(SIGNED_GCS, FILENAME);
        expect(url).toContain('fn.example/audioRendition');
        expect(url).toContain(encodeURIComponent(SIGNED_GCS));
    });

    it('returns null when no provider is configured at all', () => {
        // Which is how the download degrades to `original` rather than 500ing on
        // a missing optional dependency.
        delete process.env.AUDIO_RENDITION_FUNCTION_URL;
        expect(getRenditionServiceUrl()).toBeNull();
        expect(buildRenditionDownloadUrl(SIGNED_GCS, FILENAME)).toBeNull();
    });

    it('still serves Antiphony sources with the old service unconfigured', () => {
        // The end state after step 4f deletes `apps/audio-rendition`.
        delete process.env.AUDIO_RENDITION_FUNCTION_URL;
        process.env.ANTIPHONY_RENDITIONS = 'true';
        expect(buildRenditionDownloadUrl(ANTIPHONY_PROXY, FILENAME)).toContain('format=mp3');
        expect(buildRenditionDownloadUrl(SIGNED_GCS, FILENAME)).toBeNull();
    });

    it('strips trailing slashes off the configured base', () => {
        process.env.AUDIO_RENDITION_FUNCTION_URL = 'https://fn.example/audioRendition///';
        expect(buildRenditionDownloadUrl(SIGNED_GCS, FILENAME)).toContain('https://fn.example/audioRendition?src=');
    });
});
