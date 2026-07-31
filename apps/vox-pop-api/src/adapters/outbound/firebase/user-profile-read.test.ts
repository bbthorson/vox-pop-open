import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for the batched `loadUserProfiles` (Stream 4 F4 identity
 * hydration) and the single-doc `getLinkedDid`. Mocks `firebase-admin` with an
 * in-memory `users` collection + `db.getAll`, mirroring
 * `prompt-app-state.test.ts`'s style.
 */

const docs: Record<string, Record<string, unknown> | undefined> = {};

function snapshot(id: string) {
    return { id, exists: id in docs, data: () => docs[id] };
}

const getAllSpy = vi.fn(async (...refs: { id: string }[]) => refs.map((ref) => snapshot(ref.id)));

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (name: string) => {
            if (name !== 'users') throw new Error(`unexpected collection ${name}`);
            // `id` alone serves the `getAll` path (which only reads refs);
            // `get()` serves the single-doc reads like `getLinkedDid`.
            return { doc: (id: string) => ({ id, get: async () => snapshot(id) }) };
        },
        getAll: getAllSpy,
    }),
}));

process.env.LOG_LEVEL = 'silent';

const { loadUserProfiles, getLinkedDid } = await import('./user-profile-read.js');

beforeEach(() => {
    vi.clearAllMocks();
    for (const k of Object.keys(docs)) delete docs[k];
    getAllSpy.mockImplementation(async (...refs: { id: string }[]) => refs.map((ref) => snapshot(ref.id)));
});

describe('loadUserProfiles', () => {
    it('returns an empty map without hitting Firestore for empty input', async () => {
        const result = await loadUserProfiles([]);
        expect(result.size).toBe(0);
        expect(getAllSpy).not.toHaveBeenCalled();
    });

    it('batches across uids in one getAll, injecting id and skipping missing docs', async () => {
        docs['u1'] = { handle: 'alice', phoneNumber: '+15550001111' };
        docs['u2'] = { displayName: 'Bob' };

        const result = await loadUserProfiles(['u1', 'u2', 'u3-missing']);

        expect(getAllSpy).toHaveBeenCalledTimes(1);
        expect(result.get('u1')?.id).toBe('u1');
        expect(result.get('u1')?.handle).toBe('alice');
        expect(result.get('u2')?.displayName).toBe('Bob');
        expect(result.has('u3-missing')).toBe(false);
    });

    it('drops deactivated and blank/duplicate ids before the fetch', async () => {
        docs['u1'] = { handle: 'alice' };
        docs['gone'] = { status: 'deactivated', handle: 'ghost' };

        const result = await loadUserProfiles(['u1', '  ', 'u1', 'gone']);

        const refsPassed = getAllSpy.mock.calls[0] as unknown as { id: string }[];
        expect(refsPassed.map((r) => r.id)).toEqual(['u1', 'gone']);
        expect(result.has('u1')).toBe(true);
        expect(result.has('gone')).toBe(false);
    });
});

describe('getLinkedDid', () => {
    it('returns the linked DID for a creator who completed AT Proto OAuth', async () => {
        docs['creator'] = { handle: 'alice', bluesky: { handle: 'alice.bsky.social', did: 'did:plc:abc123' } };

        await expect(getLinkedDid('creator')).resolves.toBe('did:plc:abc123');
    });

    /*
     * The replier case, and the one that must never regress: phone-OTP users and
     * voicemail callers (`ensureUserForPhone`) have no `bluesky` field and never
     * will — `specs/auth-architecture.md` is explicit that repliers are never
     * required to hold an AT Protocol account. A null here is the correct,
     * common answer, not a failure.
     */
    it('returns null for a phone-minted uid with no linked identity', async () => {
        docs['replier'] = { handle: '', phoneNumber: '+15550001111' };

        await expect(getLinkedDid('replier')).resolves.toBeNull();
    });

    it('returns null for a missing user doc', async () => {
        await expect(getLinkedDid('nobody')).resolves.toBeNull();
    });

    it('returns null for blank input without hitting Firestore', async () => {
        await expect(getLinkedDid('   ')).resolves.toBeNull();
    });

    /*
     * `showBlueskyPublicly` gates the PUBLIC PROFILE PROJECTION, not authorship.
     * A creator who keeps their Bluesky link off their profile still authored the
     * post as that DID, so this read — which deliberately bypasses
     * `ProfileViewSchema`/`toPublicProfile` — must ignore the flag entirely.
     * Routing it through `loadUserProfile` would silently drop the DID here.
     */
    it('ignores showBlueskyPublicly — that flag governs display, not authorship', async () => {
        docs['private'] = {
            handle: 'carol',
            showBlueskyPublicly: false,
            bluesky: { handle: 'carol.bsky.social', did: 'did:plc:hidden' },
        };

        await expect(getLinkedDid('private')).resolves.toBe('did:plc:hidden');
    });

    /*
     * Deactivated docs read as absent through `parseProfileDoc`, but authorship
     * of an already-created record is not a function of current account status —
     * and a deactivated account cannot reach a post-create path anyway.
     */
    it('still resolves a DID on a deactivated account', async () => {
        docs['gone'] = { status: 'deactivated', bluesky: { handle: 'x.bsky.social', did: 'did:plc:gone' } };

        await expect(getLinkedDid('gone')).resolves.toBe('did:plc:gone');
    });

    it('returns null when bluesky exists but carries no usable did', async () => {
        docs['partial'] = { bluesky: { handle: 'd.bsky.social', did: '' } };

        await expect(getLinkedDid('partial')).resolves.toBeNull();
    });
});
