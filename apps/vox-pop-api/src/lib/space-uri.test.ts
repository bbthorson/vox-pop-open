import { describe, expect, it } from 'vitest';
import { postIdFromUri, publicRecordUri, spaceRecordUri, spaceUri } from './space-uri';

const SPACE = { type: 'audio.voxpop.space.replies', skey: 'p1' };
const DID = 'did:web:did.voxpop.audio';

describe('space-uri', () => {
    it('builds the current shapes: at:// for public records, at:space/ for spaces', () => {
        expect(publicRecordUri(DID, 'dev.antiphony.audio.post', 'p1')).toBe(
            'at://did:web:did.voxpop.audio/dev.antiphony.audio.post/p1',
        );
        expect(spaceUri(DID, SPACE)).toBe('at:space/did:web:did.voxpop.audio/audio.voxpop.space.replies/p1');
        expect(spaceRecordUri(DID, SPACE, DID, 'dev.antiphony.audio.post', 'r1')).toBe(
            'at:space/did:web:did.voxpop.audio/audio.voxpop.space.replies/p1/did:web:did.voxpop.audio/dev.antiphony.audio.post/r1',
        );
    });

    it('refuses to build a space URI from a part that is not valid', () => {
        expect(() => spaceUri('did.voxpop.audio', SPACE)).toThrow();
        expect(() => spaceUri(DID, { ...SPACE, skey: 'a/b' })).toThrow();
        expect(() => spaceRecordUri(DID, SPACE, DID, 'post', 'r1')).toThrow();
    });

    it('reads the rkey from a public URI, a space URI, and the alpha-era space form', () => {
        expect(postIdFromUri('at://did:plc:org/dev.antiphony.audio.post/p1')).toBe('p1');
        expect(postIdFromUri(spaceRecordUri(DID, SPACE, DID, 'dev.antiphony.audio.post', 'r1'))).toBe('r1');
        // Replies recorded before 2026-11-24 still name their space parent this way: the post id is still the last segment.
        expect(
            postIdFromUri('at://did:plc:org/space/audio.voxpop.space.replies/p1/did:plc:org/dev.antiphony.audio.post/r1'),
        ).toBe('r1');
    });
});
