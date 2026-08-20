import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for `actingIdentity` — the helper that decides what the BFF
 * asserts to Antiphony on a post CREATE. Mocks the Firestore read so these stay
 * pure; `getLinkedDid` itself is covered in `user-profile-read.test.ts`.
 */

const getLinkedDidMock = vi.fn<(uid: string) => Promise<string | null>>();

vi.mock('../adapters/outbound/postgres/user-profile-read.js', () => ({
    getLinkedDid: (uid: string) => getLinkedDidMock(uid),
}));

process.env.LOG_LEVEL = 'silent';

const { actingIdentity } = await import('./acting-identity.js');

beforeEach(() => {
    vi.clearAllMocks();
});

describe('actingIdentity', () => {
    it('carries the DID alongside the uid when one is linked', async () => {
        getLinkedDidMock.mockResolvedValue('did:plc:abc123');

        await expect(actingIdentity('u-creator')).resolves.toEqual({
            actingActor: 'u-creator',
            actingActorDid: 'did:plc:abc123',
        });
    });

    /*
     * The acting actor stays the Firebase uid in every case. It doubles as the
     * read-side author/viewer filter key on ~15 GET call sites, so a DID here
     * would strand those reads against records indexed under the uid.
     */
    it('never substitutes the DID for the acting actor', async () => {
        getLinkedDidMock.mockResolvedValue('did:plc:abc123');

        const identity = await actingIdentity('u-creator');

        expect(identity.actingActor).toBe('u-creator');
    });

    it('omits the DID key entirely for a replier with no linked identity', async () => {
        getLinkedDidMock.mockResolvedValue(null);

        const identity = await actingIdentity('u-replier');

        expect(identity).toEqual({ actingActor: 'u-replier' });
        expect('actingActorDid' in identity).toBe(false);
    });

    /*
     * Attribution is additive: a Firestore hiccup should cost the post its
     * `authorDid`, not its existence. Losing the DID writes exactly the record
     * we'd have written before this change; throwing would 500 an otherwise
     * valid create.
     */
    it('degrades to uid-only rather than throwing when the DID read fails', async () => {
        getLinkedDidMock.mockRejectedValue(new Error('firestore unavailable'));

        await expect(actingIdentity('u-creator')).resolves.toEqual({ actingActor: 'u-creator' });
    });
});
