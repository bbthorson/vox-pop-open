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
 *  - **`getLinkedDid` must not go through the view.** The view's `bluesky` is a
 *    display projection (it needs a verified handle too); authorship is the
 *    column, and reading it through the view could stamp the wrong `authorDid`
 *    with no error anywhere.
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

    it('has no users.email_* columns after migration 0020', async () => {
        const { rows } = await harness.db.query<{ column_name: string }>(
            `SELECT column_name FROM information_schema.columns
             WHERE table_name = 'users' AND column_name IN ('email_hash', 'email_ciphertext')`,
        );
        expect(rows).toEqual([]);

        const profile = (await read.loadUserProfile('u-1')) as Record<string, unknown>;
        expect(profile.email).toBeUndefined();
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

    it('goes by the atproto handle once one is linked, lower-cased', async () => {
        await setColumns('u-1', { bluesky_handle: 'Brad.Example.com', bluesky_did: 'did:plc:abc' });
        expect((await read.loadUserProfile('u-1'))?.handle).toBe('brad.example.com');
    });

    it('goes by the DID when the atproto handle never verified', async () => {
        await setColumns('u-1', { handle: 'brad', bluesky_did: 'did:plc:abc' });
        expect((await read.loadUserProfile('u-1'))?.handle).toBe('did:plc:abc');
    });

    it('keeps its Vox Pop handle as a label when it has no atproto identity', async () => {
        await setColumns('u-1', { handle: 'brad' });
        expect((await read.loadUserProfile('u-1'))?.handle).toBe('brad');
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
        await setColumns('u-1', {
            handle: 'brad',
            display_name: 'Brad',
            bluesky_handle: 'brad.example.com',
            bluesky_did: 'did:plc:abc',
        });
        await harness.db.query(`INSERT INTO handles (handle, uid) VALUES ('brad', 'u-1')`);
    });

    it('resolves a current atproto handle, case-insensitively, with or without the @', async () => {
        expect((await read.getUserProfileByHandle('Brad.Example.com'))?.id).toBe('u-1');
        expect((await read.getUserProfileByHandle('  @brad.example.com  '))?.id).toBe('u-1');
    });

    it('resolves a DID, case-preserved', async () => {
        expect((await read.getUserProfileByHandle('did:plc:abc'))?.id).toBe('u-1');
        expect(await read.getUserProfileByHandle('did:plc:ABC')).toBeNull();
        expect(await read.getUserProfileByHandle('did:plc:nobody')).toBeNull();
    });

    it('gives a shared stale handle to whoever confirmed it last', async () => {
        // u-2 moved off the handle but has not signed in since; u-1 holds it now.
        await setColumns('u-2', {
            bluesky_handle: 'brad.example.com',
            bluesky_did: 'did:plc:two',
            updated_at: '2020-01-01T00:00:00Z',
        });
        expect((await read.getUserProfileByHandle('brad.example.com'))?.id).toBe('u-1');
    });

    it('resolves a former atproto handle, unless someone holds it now', async () => {
        await harness.db.query(
            `INSERT INTO atproto_handle_aliases (handle, uid) VALUES ('brad.bsky.social', 'u-1')`,
        );
        expect((await read.getUserProfileByHandle('brad.bsky.social'))?.id).toBe('u-1');

        await setColumns('u-2', { bluesky_handle: 'brad.bsky.social', bluesky_did: 'did:plc:new' });
        expect((await read.getUserProfileByHandle('brad.bsky.social'))?.id).toBe('u-2');
    });

    it('no longer resolves a Vox Pop handle or a uid', async () => {
        // Public URLs name atproto identities since 2026-12-20; only the few
        // `LEGACY_HANDLES` with shared links are kept.
        expect(await read.getUserProfileByHandle('brad')).toBeNull();
        expect(await read.getUserProfileByHandle('u-1')).toBeNull();
    });

    it('still resolves a legacy handle whose prompt links were shared', async () => {
        await setColumns('u-2', { bluesky_handle: 'bbthorson.bsky.social', bluesky_did: 'did:plc:txpgv6pdn4vr5rnbiv4uveo4' });
        expect((await read.getUserProfileByHandle('bbthorson'))?.handle).toBe('bbthorson.bsky.social');
    });

    it('reads a deactivated account as absent', async () => {
        await setColumns('u-1', { status: 'deactivated' });
        expect(await read.getUserProfileByHandle('brad.example.com')).toBeNull();
        expect(await read.getUserProfileByHandle('did:plc:abc')).toBeNull();
    });

    it('resolves nothing for blank or slash-bearing input', async () => {
        expect(await read.getUserProfileByHandle('')).toBeNull();
        expect(await read.getUserProfileByHandle('   ')).toBeNull();
        expect(await read.getUserProfileByHandle('brad.example.com/../admin')).toBeNull();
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
    it('lists the URL each public page lives at, plus org slugs', async () => {
        await harness.seedUsers('u-3', 'u-4');
        await harness.db.query(
            `INSERT INTO handles (handle, uid) VALUES
                ('brad', 'u-1'), ('nodid', 'u-2'), ('didonly', 'u-3'), ('gone', 'u-4'), ('acme', 'system')`,
        );
        await setColumns('u-1', { bluesky_handle: 'Brad.Example.com', bluesky_did: 'did:plc:abc' });
        await setColumns('u-3', { bluesky_did: 'did:plc:xyz' });
        await setColumns('u-4', { bluesky_handle: 'gone.example.com', bluesky_did: 'did:plc:gone', status: 'deactivated' });

        expect(await read.listAllHandles()).toEqual(['acme', 'brad.example.com', 'did:plc:xyz']);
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
