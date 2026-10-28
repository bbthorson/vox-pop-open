import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * The profile read surface against a real Postgres.
 *
 * Two things here are easy to get wrong and invisible when you do, so they carry
 * most of the tests:
 *
 *  - **NULL is not always `null`.** `ProfileViewSchema` is `.nullable()` on the
 *    four fields the settings form can clear and `.optional()`-only on the rest,
 *    so a NULL in the wrong column is a parse failure rather than a missing
 *    value. The mapper's `nullToUndefined` calls are what separate them.
 *  - **`getLinkedDid` must not go through the view.** `showBlueskyPublicly`
 *    governs profile *display*; a creator who keeps their Bluesky link private
 *    still authored their posts as that DID, and reading it through the view
 *    would stamp the wrong `authorDid` with no error anywhere.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const read = await import('./user-profile-read.js');
const { sealPii } = await import('../../../lib/pii-crypto.js');

beforeEach(async () => {
    await harness.reset();
    await harness.seedUsers('u-1', 'u-2');
});
afterAll(() => harness.close());

async function setColumns(uid: string, patch: Record<string, unknown>): Promise<void> {
    const keys = Object.keys(patch);
    const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
    await harness.db.query(`UPDATE users SET ${sets} WHERE uid = $1`, [uid, ...Object.values(patch)]);
}

async function sealedPhone(uid: string, phoneNumber: string) {
    const phone = await sealPii('users.phone', uid, phoneNumber);
    return { phone_hash: phone.hash, phone_ciphertext: phone.ciphertext };
}

describe('loadUserProfile', () => {
    it('returns null for a uid nobody holds, and for blank input', async () => {
        expect(await read.loadUserProfile('ghost')).toBeNull();
        expect(await read.loadUserProfile('')).toBeNull();
        expect(await read.loadUserProfile('   ')).toBeNull();
    });

    it('maps the columns a caller actually sees', async () => {
        await setColumns('u-1', {
            handle: 'brad',
            display_name: 'Brad',
            bio: 'hi',
            avatar_url: 'https://cdn.test/a.png',
            website: 'https://x.test',
            usage_intent: 'podcaster',
            ...(await sealedPhone('u-1', '+15551234567')),
            is_verified: true,
            tier: 'creator_pro',
            unread_reply_count: 3,
        });

        expect(await read.loadUserProfile('u-1')).toMatchObject({
            id: 'u-1',
            handle: 'brad',
            displayName: 'Brad',
            bio: 'hi',
            avatarUrl: 'https://cdn.test/a.png',
            website: 'https://x.test',
            usageIntent: 'podcaster',
            phoneNumber: '+15551234567',
            isVerified: true,
            tier: 'creator_pro',
            unreadReplyCount: 3,
        });
    });

    /**
     * The `tier_*` provenance cluster, `domain`, `status` and `deactivated_at`
     * sit on the table and must not reach a caller. The mapper builds the view
     * explicitly so the omission is a decision, not an incidental Zod strip.
     */
    it('does not leak the columns the view never carried', async () => {
        await setColumns('u-1', {
            tier_source: 'manual_grant',
            tier_granted_by: 'admin-1',
            domain: 'voxpop.com',
        });

        const profile = (await read.loadUserProfile('u-1')) as Record<string, unknown>;
        expect(profile.tierSource).toBeUndefined();
        expect(profile.tierGrantedBy).toBeUndefined();
        expect(profile.domain).toBeUndefined();
    });

    it('never surfaces an email address, even one left in the columns', async () => {
        // Sign-in is AT Protocol only (2026-10-28) and migration 0016 cleared
        // the stored addresses; the columns stay until a later drop. A value
        // written there by anything must still not reach a caller.
        const email = await sealPii('users.email', 'u-1', 'brad@x.test');
        await setColumns('u-1', { email_hash: email.hash, email_ciphertext: email.ciphertext });

        const profile = (await read.loadUserProfile('u-1')) as Record<string, unknown>;
        expect(profile.email).toBeUndefined();
        expect(JSON.stringify(profile)).not.toContain('brad@x.test');
    });

    it('keeps a cleared field as null and an unset one as undefined', async () => {
        // `displayName` is `.nullable()` — the form stores null when it
        // clears it, and the wire has to keep the distinction. `isVerified` is
        // `.optional()` and not nullable, so a NULL there must arrive absent or
        // the parse fails.
        const profile = await read.loadUserProfile('u-1');
        expect(profile?.displayName).toBeNull();
        expect(profile?.isVerified).toBeUndefined();
        expect(profile?.lastSeenAt).toBeUndefined();
    });

    it('materialises the stats zeros rather than preserving their absence', async () => {
        // A user with no stats reads as `{0,0,0}` rather than `undefined` —
        // a difference no caller could act on, because they all coalesce.
        expect((await read.loadUserProfile('u-1'))?.stats).toEqual({
            followers: 0,
            following: 0,
            prompts: 0,
        });
    });

    it('emits bluesky only when both halves are present', async () => {
        expect((await read.loadUserProfile('u-1'))?.bluesky).toBeUndefined();

        await setColumns('u-1', { bluesky_handle: 'brad.bsky.social', bluesky_did: 'did:plc:abc' });
        expect((await read.loadUserProfile('u-1'))?.bluesky).toEqual({
            handle: 'brad.bsky.social',
            did: 'did:plc:abc',
        });
    });

    it('reads a deactivated account as absent', async () => {
        await setColumns('u-1', { status: 'deactivated' });
        expect(await read.loadUserProfile('u-1')).toBeNull();
    });
});

describe('loadUserProfiles', () => {
    it('fetches a batch in one round trip and skips what it cannot serve', async () => {
        await setColumns('u-1', { display_name: 'One' });
        await setColumns('u-2', { status: 'deactivated' });

        const found = await read.loadUserProfiles(['u-1', 'u-2', 'ghost', '', 'u-1']);

        expect([...found.keys()]).toEqual(['u-1']);
        expect(found.get('u-1')?.displayName).toBe('One');
    });

    it('short-circuits on an empty or blank-only list', async () => {
        expect((await read.loadUserProfiles([])).size).toBe(0);
        expect((await read.loadUserProfiles(['', '  '])).size).toBe(0);
    });
});

describe('getUserProfileByHandle', () => {
    beforeEach(async () => {
        await setColumns('u-1', { handle: 'brad', display_name: 'Brad' });
        await harness.db.query(`INSERT INTO handles (handle, uid) VALUES ('brad', 'u-1')`);
    });

    it('resolves through the reservation index, case-insensitively', async () => {
        expect((await read.getUserProfileByHandle('BRAD'))?.id).toBe('u-1');
        expect((await read.getUserProfileByHandle('  brad  '))?.id).toBe('u-1');
    });

    it('falls back to the users.handle column for rows predating the index', async () => {
        await setColumns('u-2', { handle: 'legacy' });
        expect((await read.getUserProfileByHandle('legacy'))?.id).toBe('u-2');
    });

    it('falls back to treating the input as a raw uid, case-preserved', async () => {
        // Uids are case-sensitive, so this step must NOT lowercase.
        expect((await read.getUserProfileByHandle('u-1'))?.id).toBe('u-1');
    });

    it('never resolves the empty handle to an unonboarded user', async () => {
        // Eight of the thirteen live users store `handle = ''`. A blank input
        // returns before the query, but the query itself also excludes them.
        expect(await read.getUserProfileByHandle('')).toBeNull();
        expect(await read.getUserProfileByHandle('   ')).toBeNull();
    });

    it('treats a slash-bearing handle as unresolvable', async () => {
        // A parameterized equality has no path reading, so a slash is just part
        // of a handle nobody holds — no guard to remember.
        expect(await read.getUserProfileByHandle('brad/../admin')).toBeNull();
    });
});

describe('getLinkedDid', () => {
    it('returns the DID regardless of the public-display flag', async () => {
        await setColumns('u-1', {
            bluesky_handle: 'brad.bsky.social',
            bluesky_did: 'did:plc:abc',
            show_bluesky_publicly: false,
        });
        // Going through the view would strip `bluesky` here and stamp the wrong
        // `authorDid` on every post that user creates.
        expect(await read.getLinkedDid('u-1')).toBe('did:plc:abc');
    });

    it('returns the DID for a deactivated account too', async () => {
        // Authorship of an already-created record is not a function of current
        // account status.
        await setColumns('u-1', { bluesky_did: 'did:plc:abc', status: 'deactivated' });
        expect(await read.getLinkedDid('u-1')).toBe('did:plc:abc');
    });

    it('returns null when nothing is linked', async () => {
        expect(await read.getLinkedDid('u-1')).toBeNull();
        expect(await read.getLinkedDid('ghost')).toBeNull();
        expect(await read.getLinkedDid('')).toBeNull();
    });
});

describe('listAllHandles', () => {
    it('enumerates the reservation index for the sitemap', async () => {
        await harness.db.query(
            `INSERT INTO handles (handle, uid) VALUES ('brad', 'u-1'), ('acme', 'system')`,
        );
        expect(await read.listAllHandles()).toEqual(['acme', 'brad']);
    });
});

describe('contact PII at rest', () => {
    it('refuses a ciphertext moved onto another user, rather than reading it as theirs', async () => {
        // The ciphertext is bound to its uid (AES-GCM associated data), so a row
        // swap or a copied value fails closed instead of leaking u-1's number as u-2's.
        await setColumns('u-2', await sealedPhone('u-1', '+15551234567'));
        await expect(read.loadUserProfile('u-2')).rejects.toThrow();
    });
});
