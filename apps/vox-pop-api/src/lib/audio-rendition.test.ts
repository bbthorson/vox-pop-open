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

const { antiphonyServesRenditions, antiphonyRenditionUrl, buildRenditionDownloadUrl } =
    await import('./audio-rendition.js');

const ANTIPHONY_PROXY = 'https://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2Fbafkreiabc';
const SIGNED_GCS =
    'https://storage.googleapis.com/antiphony-core.firebasestorage.app/blobs/voxpop/bafkreiabc?X-Goog-Signature=abc';

const originalEnv = { ...process.env };

beforeEach(() => {
    // `AUDIO_RENDITION_FUNCTION_URL` was seeded here until `apps/audio-rendition`
    // was deleted. Nothing reads it now; a leftover value in a developer's shell
    // must not resurrect a provider that no longer exists.
    delete process.env.AUDIO_RENDITION_FUNCTION_URL;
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

    it("keeps a reply's playback signature: Antiphony signs the blob, not the format", () => {
        // Reply audio lives in a space and plays only with `exp` + `sig`. Antiphony
        // leaves `format` out of the signature, so the rendition is the same URL
        // with one more parameter, and dropping the signature would 404 it.
        const parsed = new URL(antiphonyRenditionUrl(`${ANTIPHONY_PROXY}&exp=1760003600&sig=AbC_-123`)!);
        expect(parsed.searchParams.get('format')).toBe('mp3');
        expect(parsed.searchParams.get('exp')).toBe('1760003600');
        expect(parsed.searchParams.get('sig')).toBe('AbC_-123');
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
    it('serves nothing while the flag is unset', () => {
        // The flag is no longer a chooser between two providers — it is the only
        // switch. Unset means no rendition at all, and the download degrades to
        // the raw stored blob rather than 500ing.
        expect(buildRenditionDownloadUrl(ANTIPHONY_PROXY)).toBeNull();
        expect(buildRenditionDownloadUrl(SIGNED_GCS)).toBeNull();
    });

    it('returns Antiphony\'s URL once the flag is set', () => {
        process.env.ANTIPHONY_RENDITIONS = 'true';
        const url = buildRenditionDownloadUrl(ANTIPHONY_PROXY);
        expect(url).toContain('api.antiphony.dev');
        expect(url).toContain('format=mp3');
        // Antiphony sets no `Content-Disposition`, so there is no filename to
        // send it — the BFF's media route owns that header now, which is why
        // this function no longer takes one.
        expect(url).not.toContain('filename');
    });

    it('returns null for a source Antiphony cannot serve, rather than falling through', () => {
        // This is the behaviour change from deleting `apps/audio-rendition`.
        // A legacy record carrying a signed storage URL used to fall THROUGH to
        // that service; there is nothing to fall through to now, so it degrades
        // to `original`. Serving the webm under an `.mp3` name would be worse.
        process.env.ANTIPHONY_RENDITIONS = 'true';
        expect(buildRenditionDownloadUrl(SIGNED_GCS)).toBeNull();
    });

    it('ignores a stale AUDIO_RENDITION_FUNCTION_URL in the environment', () => {
        // The deleted service's var. If it is still set somewhere — a stale
        // wrangler entry, a developer's shell — it must have no effect at all,
        // because the host it names is gone and a URL pointing there would fail
        // the probe on every download instead of degrading cleanly.
        process.env.AUDIO_RENDITION_FUNCTION_URL = 'https://fn.example/audioRendition';
        expect(buildRenditionDownloadUrl(SIGNED_GCS)).toBeNull();

        process.env.ANTIPHONY_RENDITIONS = 'true';
        expect(buildRenditionDownloadUrl(ANTIPHONY_PROXY)).toContain('api.antiphony.dev');
        expect(buildRenditionDownloadUrl(SIGNED_GCS)).toBeNull();
    });
});
