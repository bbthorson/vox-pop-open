import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * The identity write surface against a real Postgres — see `testing/harness.ts`
 * for why these are not mocked-SQL tests.
 *
 * ## What these can and cannot prove
 *
 * They prove the SQL and the schema agree: that a claim writes both halves, that
 * a rename releases the old name, that a collision raises `ConflictError` rather
 * than a raw 23505, that a deactivation releases the handle *and* the sessions.
 *
 * They cannot prove the **locking**. PGlite is a single connection, so
 * `SELECT … FOR UPDATE` never blocks and two "concurrent" claims are simply
 * sequential. That is exactly why `scripts/verify-wave4.ts` runs the reservation
 * against real Neon rather than only reading rows back — the same reasoning
 * `verify-wave3.ts` gives for rotation, and the reason it is the script this one
 * was copied from.
 *
 * What *is* provable here is the half the lock does not cover: the insert race,
 * where there is no row to lock and the primary key is the whole defense. A
 * pre-existing row plus a second claimant is that race's outcome, and it is
 * tested below.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const write = await import('./user-identity-write.js');
const read = await import('./user-profile-read.js');
const auth = await import('./user-auth.js');
const { ConflictError, NotFoundError } = await import('shared/errors');

beforeEach(async () => {
    await harness.reset();
    await harness.seedUsers('u-1', 'u-2');
});
afterAll(() => harness.close());

async function handleOwner(handle: string): Promise<string | undefined> {
    const { rows } = await harness.db.query<{ uid: string }>(
        'SELECT uid FROM handles WHERE handle = $1',
        [handle],
    );
    return rows[0]?.uid;
}

async function storedHandle(uid: string): Promise<string | null | undefined> {
    const { rows } = await harness.db.query<{ handle: string | null }>(
        'SELECT handle FROM users WHERE uid = $1',
        [uid],
    );
    return rows[0]?.handle;
}

describe('findUidsByDids', () => {
    it('answers the uids linked to any of the DIDs, skipping unknown ones', async () => {
        await harness.db.query(`UPDATE users SET bluesky_did = 'did:plc:a' WHERE uid = 'u-1'`);
        await harness.db.query(`UPDATE users SET bluesky_did = 'did:web:b.example' WHERE uid = 'u-2'`);

        expect((await write.findUidsByDids(['did:plc:a', 'did:web:b.example', 'did:plc:none'])).sort()).toEqual([
            'u-1',
            'u-2',
        ]);
        expect(await write.findUidsByDids([])).toEqual([]);
    });
});

describe('ensureUserStub', () => {
    it("creates the row with '' — the unonboarded marker, not NULL", async () => {
        expect(await write.ensureUserStub('fresh')).toBe(true);
        // `(dashboard)/layout` redirects on `!profile.handle`, and the field has
        // to exist for that to mean "not onboarded" rather than "forgotten".
        expect(await storedHandle('fresh')).toBe('');
    });

    it('reports false on a second sight rather than throwing', async () => {
        await write.ensureUserStub('fresh');
        expect(await write.ensureUserStub('fresh')).toBe(false);
    });

    it('does not disturb an existing profile', async () => {
        await write.claimHandle('u-1', 'brad');
        expect(await write.ensureUserStub('u-1')).toBe(false);
        expect(await storedHandle('u-1')).toBe('brad');
    });
});

describe('claimHandle', () => {
    it('writes both halves — the reservation and the profile field', async () => {
        await write.claimHandle('u-1', 'brad');

        expect(await handleOwner('brad')).toBe('u-1');
        expect(await storedHandle('u-1')).toBe('brad');
    });

    it('is idempotent — re-claiming your own name is a no-op success', async () => {
        // A UI that re-POSTs on focus must not 409 the user out of their own
        // name, and the reservation's `created_at` must survive.
        await write.claimHandle('u-1', 'brad');
        const { rows: before } = await harness.db.query<{ created_at: Date }>(
            'SELECT created_at FROM handles WHERE handle = $1',
            ['brad'],
        );

        await expect(write.claimHandle('u-1', 'brad')).resolves.toBeUndefined();

        const { rows: after } = await harness.db.query<{ created_at: Date }>(
            'SELECT created_at FROM handles WHERE handle = $1',
            ['brad'],
        );
        expect(after[0]!.created_at).toEqual(before[0]!.created_at);
    });

    it('releases the old name on a rename, so it can be reclaimed', async () => {
        await write.claimHandle('u-1', 'brad');
        await write.claimHandle('u-1', 'bradley');

        expect(await handleOwner('brad')).toBeUndefined();
        expect(await handleOwner('bradley')).toBe('u-1');
        expect(await storedHandle('u-1')).toBe('bradley');

        // The whole point of releasing it.
        await write.claimHandle('u-2', 'brad');
        expect(await handleOwner('brad')).toBe('u-2');
    });

    it("raises ConflictError, not a raw 23505, when someone else holds it", async () => {
        await write.claimHandle('u-1', 'brad');
        await expect(write.claimHandle('u-2', 'brad')).rejects.toBeInstanceOf(ConflictError);
        // And the loser keeps whatever they had — the transaction rolled back.
        expect(await storedHandle('u-2')).toBeNull();
    });

    it('refuses a handle an organization already holds as its slug', async () => {
        // Users and orgs share one public namespace because
        // `GET /resolve/:handle` composes both halves. The check runs inside the
        // claim transaction.
        await harness.db.query(
            `INSERT INTO organizations (id, name, slug, owner_id, created_at)
             VALUES ('org-1', 'Acme', 'acme', 'system', now())`,
        );
        await expect(write.claimHandle('u-1', 'acme')).rejects.toBeInstanceOf(ConflictError);
        expect(await handleOwner('acme')).toBeUndefined();
    });
});

describe('updateUserProfile', () => {
    it('claims the handle and links the identity in one transaction', async () => {
        // The sign-in path's whole reason for not calling `claimHandle` and then
        // updating: a crash between the two leaves a user holding a name with no
        // identity behind it.
        await write.updateUserProfile('u-1', {
            handle: 'brad',
            displayName: 'Brad',
            bluesky: { handle: 'bbthorson.bsky.social', did: 'did:plc:abc' },
        });

        expect(await handleOwner('brad')).toBe('u-1');
        expect(await write.findUserByDid('did:plc:abc')).toBe('u-1');
        expect((await read.loadUserProfile('u-1'))?.displayName).toBe('Brad');
    });

    it('rolls the reservation back when the handle is taken', async () => {
        await write.claimHandle('u-2', 'brad');

        await expect(
            write.updateUserProfile('u-1', { handle: 'brad', displayName: 'Brad' }),
        ).rejects.toBeInstanceOf(ConflictError);

        // Nothing was written — which is what lets the sign-in path try the next
        // candidate handle safely.
        expect(await handleOwner('brad')).toBe('u-2');
        expect((await read.loadUserProfile('u-1'))?.displayName).toBeNull();
    });

    it('writes only the fields it was given', async () => {
        await write.updateUserProfile('u-1', { displayName: 'Brad', bio: 'hi' });
        await write.updateUserProfile('u-1', { bio: 'hello' });

        const profile = await read.loadUserProfile('u-1');
        expect(profile?.displayName).toBe('Brad');
        expect(profile?.bio).toBe('hello');
    });

    it('stores an explicit null rather than treating it as absent', async () => {
        // The settings form sends `null` when it clears a field, and
        // `ProfileViewSchema` is `.nullable()` on exactly these four for that
        // reason. `undefined` means "not in this patch"; `null` means "cleared".
        await write.updateUserProfile('u-1', { displayName: 'Brad', website: 'https://x.test' });
        await write.updateUserProfile('u-1', { website: null });

        const profile = await read.loadUserProfile('u-1');
        expect(profile?.displayName).toBe('Brad');
        expect(profile?.website).toBeNull();
    });

    it('round-trips links through jsonb', async () => {
        const links = [{ label: 'Site', url: 'https://x.test' }];
        await write.updateUserProfile('u-1', { links });
        expect((await read.loadUserProfile('u-1'))?.links).toEqual(links);
    });

    it('ignores a key with no column rather than inventing one', async () => {
        // A field added to the request schema must not be written until the
        // adapter maps it. `SETTERS` is that map, and this pins the direction it
        // fails.
        await write.updateUserProfile('u-1', {
            displayName: 'Brad',
            somethingNew: 'ignored',
        } as unknown as Parameters<typeof write.updateUserProfile>[1]);

        expect((await read.loadUserProfile('u-1'))?.displayName).toBe('Brad');
    });
});

describe('the bluesky identity pair', () => {
    it('finds a user by DID', async () => {
        await write.setBlueskyIdentity('u-1', { handle: 'brad.bsky.social', did: 'did:plc:abc' });
        expect(await write.findUserByDid('did:plc:abc')).toBe('u-1');
        expect(await write.findUserByDid('did:plc:nobody')).toBeNull();
    });

    it('throws on a uid with no row, matching the route s 404', async () => {
        await expect(
            write.setBlueskyIdentity('ghost', { handle: 'x', did: 'did:plc:x' }),
        ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('leaves a disconnected account looking like one that never connected', async () => {
        await write.setBlueskyIdentity('u-1', { handle: 'brad.bsky.social', did: 'did:plc:abc' });
        await write.removeBlueskyIdentity('u-1');

        expect(await write.findUserByDid('did:plc:abc')).toBeNull();
        // Not `{ did: null }` — the shape read paths would have to defend against.
        expect((await read.loadUserProfile('u-1'))?.bluesky).toBeUndefined();
    });

    it('will not let one DID address two accounts, and says so as a conflict', async () => {
        // `users_bluesky_did_key` is what makes `findUserByDid` a lookup rather
        // than a guess, so the refusal is right. What was wrong is how it
        // arrived: a bare SQLSTATE 23505 that the route did not recognise, so
        // one person connecting the same Bluesky handle to their second Vox Pop
        // account got a 500 instead of a sentence.
        await write.setBlueskyIdentity('u-1', { handle: 'brad.bsky.social', did: 'did:plc:abc' });
        await expect(
            write.setBlueskyIdentity('u-2', { handle: 'other.bsky.social', did: 'did:plc:abc' }),
        ).rejects.toBeInstanceOf(ConflictError);
    });

    it('links a DID whose handle did not verify, and finds it by DID', async () => {
        await write.updateUserProfile('u-1', {
            handle: 'alice',
            bluesky: { handle: null, did: 'did:web:alice.example.com' },
        });

        expect(await write.findUserByDid('did:web:alice.example.com')).toBe('u-1');
        // No handle to show, so no Bluesky link on the profile.
        expect((await read.loadUserProfile('u-1'))?.bluesky).toBeUndefined();
    });
});

describe('refreshBlueskyHandle', () => {
    async function blueskyHandle(uid: string): Promise<string | null | undefined> {
        const { rows } = await harness.db.query<{ bluesky_handle: string | null }>(
            'SELECT bluesky_handle FROM users WHERE uid = $1',
            [uid],
        );
        return rows[0]?.bluesky_handle;
    }

    it('replaces a changed handle, and the profile shows the new one', async () => {
        await write.setBlueskyIdentity('u-1', { handle: 'brad.bsky.social', did: 'did:plc:abc' });

        expect(await write.refreshBlueskyHandle('u-1', { handle: 'brad.example.com', did: 'did:plc:abc' })).toBe(true);
        expect((await read.loadUserProfile('u-1'))?.bluesky).toEqual({ handle: 'brad.example.com', did: 'did:plc:abc' });
    });

    it('writes nothing when the handle is unchanged', async () => {
        await write.setBlueskyIdentity('u-1', { handle: 'brad.bsky.social', did: 'did:plc:abc' });

        expect(await write.refreshBlueskyHandle('u-1', { handle: 'brad.bsky.social', did: 'did:plc:abc' })).toBe(false);
    });

    it('fills in a handle that did not verify at sign-up', async () => {
        await write.updateUserProfile('u-1', { handle: 'alice', bluesky: { handle: null, did: 'did:web:alice.example.com' } });

        expect(
            await write.refreshBlueskyHandle('u-1', { handle: 'alice.example.com', did: 'did:web:alice.example.com' }),
        ).toBe(true);
        expect(await blueskyHandle('u-1')).toBe('alice.example.com');
    });

    it('keeps the replaced handle as an alias, so old links still resolve', async () => {
        await write.setBlueskyIdentity('u-1', { handle: 'brad.bsky.social', did: 'did:plc:abc' });
        await write.refreshBlueskyHandle('u-1', { handle: 'brad.example.com', did: 'did:plc:abc' });

        expect((await read.getUserProfileByHandle('brad.bsky.social'))?.id).toBe('u-1');

        // Going back makes it current again, so the alias goes.
        await write.refreshBlueskyHandle('u-1', { handle: 'brad.bsky.social', did: 'did:plc:abc' });
        const { rows } = await harness.db.query<{ handle: string }>(
            'SELECT handle FROM atproto_handle_aliases WHERE uid = $1 ORDER BY handle',
            ['u-1'],
        );
        expect(rows.map((r) => r.handle)).toEqual(['brad.example.com']);
    });

    it('never writes a handle onto an account linked to a different DID', async () => {
        await write.setBlueskyIdentity('u-1', { handle: 'brad.bsky.social', did: 'did:plc:abc' });

        expect(await write.refreshBlueskyHandle('u-1', { handle: 'mallory.example.com', did: 'did:plc:other' })).toBe(false);
        expect(await blueskyHandle('u-1')).toBe('brad.bsky.social');
    });
});

describe('deactivateUser', () => {
    // partner-readiness § 0.4: signing in again must not revive the account.
    // `issueSession` refuses whatever `getAccountBlock` names.
    it('makes the account refuse sign-in', async () => {
        expect(await auth.getAccountBlock('u-1')).toBeNull();

        await write.deactivateUser('u-1');

        expect(await auth.getAccountBlock('u-1')).toBe('deactivated');
    });

    it('releases the handle, marks the row, and kills the sessions', async () => {
        await write.claimHandle('u-1', 'brad');
        await harness.db.query(
            `INSERT INTO refresh_tokens (token_hash, uid, family_id, audience, ttl_seconds, expires_at)
             VALUES ('h', 'u-1', 'f', 'creator', 300, now() + interval '1 day')`,
        );

        await write.deactivateUser('u-1');

        expect(await handleOwner('brad')).toBeUndefined();
        expect(await storedHandle('u-1')).toBe('');
        // Deactivation must revoke the refresh tokens this service mints, or the
        // session stays live. See `user-auth.ts`.
        const { rows } = await harness.db.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM refresh_tokens WHERE uid = $1',
            ['u-1'],
        );
        expect(rows[0]!.n).toBe(0);
    });

    it('reads back as absent afterwards', async () => {
        await write.claimHandle('u-1', 'brad');
        await write.deactivateUser('u-1');

        expect(await read.loadUserProfile('u-1')).toBeNull();
        expect(await read.getUserProfileByHandle('brad')).toBeNull();
    });

    it('still revokes when there is no row to deactivate', async () => {
        // Should not happen, since identity and profile are one row, but never
        // 500 the one request whose point is to let someone leave, and never
        // skip the revoke on the way out.
        await expect(write.deactivateUser('ghost')).resolves.toBeUndefined();
    });
});

describe('setUserDisabled', () => {
    async function status(uid: string) {
        const { rows } = await harness.db.query<{ status: string }>(
            'SELECT status FROM users WHERE uid = $1',
            [uid],
        );
        return rows[0]?.status;
    }

    it('disables, keeps the handle, and kills the sessions', async () => {
        await write.claimHandle('u-1', 'brad');
        await harness.db.query(
            `INSERT INTO refresh_tokens (token_hash, uid, family_id, audience, ttl_seconds, expires_at)
             VALUES ('h', 'u-1', 'f', 'creator', 300, now() + interval '1 day')`,
        );
        await harness.db.query(
            `INSERT INTO api_keys (id, uid, name, key_hash, key_hint) VALUES ('k1', 'u-1', 'script', 'kh', 'abcd')`,
        );

        expect(await write.setUserDisabled('u-1', true)).toBe(true);

        // A personal API key is a long-lived credential, so it ends with the sessions.
        const keys = await harness.db.query<{ revoked: boolean }>(
            'SELECT revoked_at IS NOT NULL AS revoked FROM api_keys WHERE id = $1',
            ['k1'],
        );
        expect(keys.rows[0]!.revoked).toBe(true);

        expect(await status('u-1')).toBe('disabled');
        expect(await auth.isUserDisabled('u-1')).toBe(true);
        expect(await auth.getAccountBlock('u-1')).toBe('disabled');
        // Reversible block, not deactivation: the name is still theirs.
        expect(await handleOwner('brad')).toBe('u-1');
        const { rows } = await harness.db.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM refresh_tokens WHERE uid = $1',
            ['u-1'],
        );
        expect(rows[0]!.n).toBe(0);
    });

    it('re-enables, and reports a repeat as no change', async () => {
        await write.claimHandle('u-1', 'brad');
        await write.setUserDisabled('u-1', true);

        expect(await write.setUserDisabled('u-1', true)).toBe(false);
        expect(await write.setUserDisabled('u-1', false)).toBe(true);
        expect(await status('u-1')).toBe('active');
        expect(await auth.isUserDisabled('u-1')).toBe(false);
    });

    it('leaves a deactivated account deactivated', async () => {
        await write.claimHandle('u-1', 'brad');
        await write.deactivateUser('u-1');

        expect(await write.setUserDisabled('u-1', true)).toBe(false);
        expect(await write.setUserDisabled('u-1', false)).toBe(false);
        expect(await status('u-1')).toBe('deactivated');
    });
});

describe('purgeOrphanedUser', () => {
    it('releases every handle the uid holds, not just the one on its row', async () => {
        await write.claimHandle('u-1', 'brad');
        // A reservation the user row does not name. The claim paths write both
        // halves transactionally so this should not arise — which is exactly
        // what a cleanup function is for.
        await harness.db.query(`INSERT INTO handles (handle, uid) VALUES ('stale', 'u-1')`);

        await write.purgeOrphanedUser('u-1');

        expect(await handleOwner('brad')).toBeUndefined();
        expect(await handleOwner('stale')).toBeUndefined();
        expect(await storedHandle('u-1')).toBeUndefined();
    });
});

describe('setUserTier', () => {
    it('writes the whole provenance cluster together', async () => {
        await write.setUserTier('u-1', 'creator_pro', 'manual_grant', 'admin-1');

        const { rows } = await harness.db.query<{
            tier: string;
            tier_source: string;
            tier_granted_by: string | null;
            tier_granted_at: Date | null;
        }>(
            'SELECT tier, tier_source, tier_granted_by, tier_granted_at FROM users WHERE uid = $1',
            ['u-1'],
        );
        expect(rows[0]).toMatchObject({
            tier: 'creator_pro',
            tier_source: 'manual_grant',
            tier_granted_by: 'admin-1',
        });
        expect(rows[0]!.tier_granted_at).toBeInstanceOf(Date);
    });

    it('clears grantedBy rather than leaving it stale on a non-manual source', async () => {
        // A `stripe`-sourced tier attributed to an admin uid would misreport who
        // is responsible for the entitlement.
        await write.setUserTier('u-1', 'creator_pro', 'manual_grant', 'admin-1');
        await write.setUserTier('u-1', 'creator_pro', 'stripe');

        const { rows } = await harness.db.query<{ tier_granted_by: string | null }>(
            'SELECT tier_granted_by FROM users WHERE uid = $1',
            ['u-1'],
        );
        expect(rows[0]!.tier_granted_by).toBeNull();
    });

    it('says so when the uid does not exist', async () => {
        // No upsert: identity and profile are one row, so a miss is a miss — and for
        // `scripts/grant-tier.mjs` that is the most useful thing to hear.
        await expect(write.setUserTier('ghost', 'creator_pro', 'manual_grant')).rejects.toThrow();
    });
});
