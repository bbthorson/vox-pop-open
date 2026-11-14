import { describe, expect, it } from 'vitest';
import { postIdFromUri, publicRecordUri, spaceRecordUri, spaceUri } from './space-uri';

const SPACE = { type: 'audio.voxpop.space.replies', skey: 'p1' };
const DID = 'did:web:did.voxpop.audio';

describe('space-uri', () => {
    it('builds the current at:// shapes', () => {
        expect(publicRecordUri(DID, 'dev.antiphony.audio.post', 'p1')).toBe(
            'at://did:web:did.voxpop.audio/dev.antiphony.audio.post/p1',
        );
        expect(spaceUri(DID, SPACE)).toBe('at://did:web:did.voxpop.audio/space/audio.voxpop.space.replies/p1');
        expect(spaceRecordUri(DID, SPACE, DID, 'dev.antiphony.audio.post', 'r1')).toBe(
            'at://did:web:did.voxpop.audio/space/audio.voxpop.space.replies/p1/did:web:did.voxpop.audio/dev.antiphony.audio.post/r1',
        );
    });

    it('reads the rkey from a public URI, a space URI, and the proposed at:space form', () => {
        expect(postIdFromUri('at://did:plc:org/dev.antiphony.audio.post/p1')).toBe('p1');
        expect(postIdFromUri(spaceRecordUri(DID, SPACE, DID, 'dev.antiphony.audio.post', 'r1'))).toBe('r1');
        // The format the protocol may adopt before the beta: the post id is still the last segment.
        expect(
            postIdFromUri('at:space/did:plc:org/audio.voxpop.space.replies/p1/did:plc:org/dev.antiphony.audio.post/r1'),
        ).toBe('r1');
    });
});
