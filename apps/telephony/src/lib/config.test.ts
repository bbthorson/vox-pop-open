import { describe, it, expect, afterEach } from 'vitest';
import { antiphonyRenditionUrl, buildRenditionUrl } from './config.js';

/**
 * Rendition URL construction, and the cutover flag that chooses between two
 * backends for it.
 *
 * The stakes are specific and asymmetric. A URL Twilio cannot decode does not
 * fail — `<Play>` fetches it, reports success, and plays roughly a minute of
 * static at a live caller, invisibly from the Twilio debugger. So the failure
 * mode these guard against is not an error, it is silence, and the only place to
 * catch it is here.
 *
 * Env is test state: `ANTIPHONY_RENDITIONS` decides which backend
 * `buildRenditionUrl` reaches, so a stray value in a developer's shell would
 * flip these assertions.
 */

const PROXY = 'https://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2Fbafkreiabc';
const SERVICE = 'https://vox-pop-audio-rendition-abc-uk.a.run.app';

const saved = {
    flag: process.env.ANTIPHONY_RENDITIONS,
    service: process.env.TELEPHONY_AUDIO_FUNCTION_URL,
};

afterEach(() => {
    for (const [key, value] of [
        ['ANTIPHONY_RENDITIONS', saved.flag],
        ['TELEPHONY_AUDIO_FUNCTION_URL', saved.service],
    ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
});

describe('antiphonyRenditionUrl', () => {
    it('appends format to an Antiphony audio-proxy URL', () => {
        // A parameter append, not a translation: `AudioEmbedView.url` has been
        // the audio proxy since Antiphony's contract 0.5.0, so the blob path is
        // already in the URL we were handed.
        const url = antiphonyRenditionUrl(PROXY);

        expect(url).not.toBeNull();
        const parsed = new URL(url!);
        expect(parsed.searchParams.get('format')).toBe('mp3');
        // And the source survives the round trip through URL parsing.
        expect(parsed.searchParams.get('url')).toBe('blobs/voxpop/bafkreiabc');
    });

    it('preserves the origin and path it was given', () => {
        const parsed = new URL(antiphonyRenditionUrl(PROXY)!);
        expect(parsed.origin).toBe('https://api.antiphony.dev');
        expect(parsed.pathname).toBe('/api/v1/audio');
    });

    it('replaces an existing format rather than appending a second', () => {
        const url = antiphonyRenditionUrl(`${PROXY}&format=wav`);
        expect(new URL(url!).searchParams.getAll('format')).toEqual(['mp3']);
    });

    it('refuses a signed storage URL', () => {
        // The case that matters most. `format` means nothing to
        // storage.googleapis.com, which would serve the webm/opus original —
        // and Twilio plays that as static while reporting success. Older
        // records and the `original` fallback both look like this.
        expect(
            antiphonyRenditionUrl(
                'https://storage.googleapis.com/antiphony-core.firebasestorage.app/blobs/voxpop/bafkreiabc?X-Goog-Signature=abc',
            ),
        ).toBeNull();
    });

    it('refuses another path on the same host', () => {
        // Matching the path, not just the origin, so a stray Antiphony URL is
        // not decorated with a parameter it does not understand.
        expect(antiphonyRenditionUrl('https://api.antiphony.dev/api/v1/posts/p1')).toBeNull();
    });

    it('refuses the audio route with no url parameter', () => {
        expect(antiphonyRenditionUrl('https://api.antiphony.dev/api/v1/audio')).toBeNull();
        expect(antiphonyRenditionUrl('https://api.antiphony.dev/api/v1/audio?url=')).toBeNull();
    });

    it.each([
        ['http://api.antiphony.dev/api/v1/audio?url=blobs%2Fa%2Fb', 'plain http'],
        ['not a url at all', 'unparseable'],
        ['', 'empty'],
    ])('refuses %j (%s)', (value) => {
        expect(antiphonyRenditionUrl(value)).toBeNull();
    });
});

describe('buildRenditionUrl — the cutover flag', () => {
    it('uses the standalone service by default', () => {
        // Unset is the shipped state. This lands dark; nothing changes until
        // someone sets the flag.
        delete process.env.ANTIPHONY_RENDITIONS;
        process.env.TELEPHONY_AUDIO_FUNCTION_URL = SERVICE;

        expect(buildRenditionUrl(PROXY)).toBe(`${SERVICE}?src=${encodeURIComponent(PROXY)}`);
    });

    it('uses Antiphony when opted in', () => {
        process.env.ANTIPHONY_RENDITIONS = 'true';
        process.env.TELEPHONY_AUDIO_FUNCTION_URL = SERVICE;

        const url = buildRenditionUrl(PROXY);
        expect(url).toContain('api.antiphony.dev');
        expect(new URL(url!).searchParams.get('format')).toBe('mp3');
    });

    it('only accepts the exact string true', () => {
        // A half-set flag must not half-cut-over. `1`, `yes`, and an empty
        // string all mean "not set" here.
        process.env.TELEPHONY_AUDIO_FUNCTION_URL = SERVICE;
        for (const value of ['1', 'yes', 'TRUE', '']) {
            process.env.ANTIPHONY_RENDITIONS = value;
            expect(buildRenditionUrl(PROXY)).toContain('a.run.app');
        }
    });

    it('falls back to the service for a source Antiphony cannot serve', () => {
        // Opted in, but the source is a signed storage URL. The old service is
        // still deployed and is exactly what is worth asking here — returning
        // null instead would lose audio Twilio could have played.
        process.env.ANTIPHONY_RENDITIONS = 'true';
        process.env.TELEPHONY_AUDIO_FUNCTION_URL = SERVICE;
        const legacy = 'https://storage.googleapis.com/bucket/blobs/voxpop/bafkreiabc';

        expect(buildRenditionUrl(legacy)).toBe(`${SERVICE}?src=${encodeURIComponent(legacy)}`);
    });

    it('returns null when neither backend is available', () => {
        // The IVR speaks the prompt title instead of playing it — a degraded
        // call, not a broken one, which is why this returns null rather than
        // throwing.
        delete process.env.ANTIPHONY_RENDITIONS;
        delete process.env.TELEPHONY_AUDIO_FUNCTION_URL;

        expect(buildRenditionUrl(PROXY)).toBeNull();
    });

    it('prefers Antiphony even with no standalone service configured', () => {
        // The end state after 4f: the old service is gone and its var is unset.
        process.env.ANTIPHONY_RENDITIONS = 'true';
        delete process.env.TELEPHONY_AUDIO_FUNCTION_URL;

        expect(buildRenditionUrl(PROXY)).toContain('format=mp3');
    });
});
