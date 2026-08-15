import { describe, expect, it } from 'vitest';
import { InvalidSourceError, buildContentDisposition, parseSourceUrl } from './rendition.js';

/**
 * Ported verbatim from `functions/src/services/audioRendition.test.ts`. The
 * assertions are unchanged on purpose: they are the evidence that the move to
 * Cloud Run did not quietly relax a trust boundary, which is only worth
 * anything if the tests did not move with the code's convenience.
 *
 * `parseSourceUrl` is the trust boundary for a *public, unauthenticated*
 * endpoint, so these are security tests rather than parsing tests.
 */

const BUCKET = 'antiphony-core.firebasestorage.app';
const CID = 'bafkreiaizikxqimn4f6c2zc6ei65u5fhqgagtjsxt42i6iyzyit5vd6obm';
const VALID = `https://storage.googleapis.com/${BUCKET}/blobs/voxpop/${CID}?X-Goog-Signature=abc`;

describe('parseSourceUrl', () => {
    it('accepts a signed Antiphony blob URL and recovers the CID as the cache key', () => {
        const { cid } = parseSourceUrl(VALID);
        expect(cid).toBe(CID);
    });

    it('rejects a foreign bucket on the allowed host — the rendition cache-poisoning vector', () => {
        // The cache key is read off the source path, so without a bucket pin a
        // caller could host their own object named with someone else's CID and
        // have it written to that prompt's rendition, then served to callers.
        expect(() =>
            parseSourceUrl(`https://storage.googleapis.com/attacker-bucket/blobs/voxpop/${CID}`),
        ).toThrow(InvalidSourceError);
    });

    it('rejects a path outside blobs/ in the right bucket', () => {
        expect(() =>
            parseSourceUrl(`https://storage.googleapis.com/${BUCKET}/renditions/telephony/${CID}`),
        ).toThrow(InvalidSourceError);
    });

    it('rejects a non-allowlisted host', () => {
        expect(() =>
            parseSourceUrl(`https://evil.example.com/${BUCKET}/blobs/voxpop/${CID}`),
        ).toThrow(InvalidSourceError);
    });

    it('rejects the GCE metadata server', () => {
        expect(() =>
            parseSourceUrl('http://169.254.169.254/computeMetadata/v1/instance/serviceaccounts'),
        ).toThrow(InvalidSourceError);
    });

    it('rejects non-https', () => {
        expect(() =>
            parseSourceUrl(`http://storage.googleapis.com/${BUCKET}/blobs/voxpop/${CID}`),
        ).toThrow(InvalidSourceError);
    });

    it('rejects a trailing segment that is not a content address', () => {
        expect(() =>
            parseSourceUrl(`https://storage.googleapis.com/${BUCKET}/blobs/voxpop/../../etc/passwd`),
        ).toThrow(InvalidSourceError);
    });

    it('rejects a malformed URL', () => {
        expect(() => parseSourceUrl('not-a-url')).toThrow(InvalidSourceError);
    });
});

/**
 * `buildContentDisposition` is the other trust boundary on the same public
 * endpoint: the name it renders comes from user-authored prompt titles and
 * handles, arriving as a query parameter anyone can set.
 */
describe('buildContentDisposition', () => {
    it('renders an ordinary name in both the quoted and RFC 5987 forms', () => {
        expect(buildContentDisposition('my-show-best-concert-alice.mp3')).toBe(
            'attachment; filename="my-show-best-concert-alice.mp3"; filename*=UTF-8\'\'my-show-best-concert-alice.mp3',
        );
    });

    it('appends .mp3 when the caller omits it', () => {
        expect(buildContentDisposition('reply')).toContain('filename="reply.mp3"');
    });

    it('cannot be made to splice a second header', () => {
        const header = buildContentDisposition('evil\r\nX-Injected: yes.mp3');
        expect(header).not.toMatch(/[\r\n]/);
        expect(header.toLowerCase()).not.toContain('x-injected:');
    });

    it('cannot be made to break out of the quoted string', () => {
        const header = buildContentDisposition('a"; whatever="b.mp3');
        // The quoted token is allowlisted, so the only quotes left are the two
        // this function wrote itself.
        expect(header.match(/"/g)).toHaveLength(2);
    });

    it('escapes the characters encodeURIComponent leaves behind, including the delimiter', () => {
        // `'` delimits the RFC 5987 parameter itself; `()*` are not attr-char.
        const header = buildContentDisposition("it's (a) *take*.mp3");
        const encoded = header.slice(header.indexOf("UTF-8''") + "UTF-8''".length);
        expect(encoded).not.toMatch(/['()*]/);
        expect(decodeURIComponent(encoded)).toBe("it's (a) *take*.mp3");
    });

    it('keeps non-Latin names intact in the encoded form and degrades the fallback', () => {
        const header = buildContentDisposition('日本語.mp3');
        expect(header).toContain('filename="___.mp3"');
        expect(header).toContain(`UTF-8''${encodeURIComponent('日本語.mp3')}`);
    });

    it('strips path separators so a name cannot imply a directory', () => {
        expect(buildContentDisposition('../../etc/passwd.mp3')).toContain(
            'filename="..-..-etc-passwd.mp3"',
        );
    });

    it('falls back to a generic name when nothing survives sanitising', () => {
        expect(buildContentDisposition('')).toContain('filename="audio.mp3"');
        expect(buildContentDisposition('\r\n\t')).toContain('filename="audio.mp3"');
    });

    it('caps the length so a huge title cannot bloat the header', () => {
        const header = buildContentDisposition('a'.repeat(500));
        expect(header).toContain(`filename="${'a'.repeat(120)}.mp3"`);
    });
});
