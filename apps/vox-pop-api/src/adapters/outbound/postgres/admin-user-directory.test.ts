import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * The console's user lookups against a real Postgres.
 *
 * What matters: each search shape reaches the right column, handle matching is
 * a literal prefix (a `%` in the input is not a wildcard), and deactivated
 * accounts are found — a support lookup that hides them cannot answer "why
 * can't this person sign in".
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const { classifyUserQuery, searchAdminUsers, getAdminUser, listAdminUserOrgs } = await import(
    './admin-user-directory.js'
);
const { sealPii } = await import('../../../lib/pii-crypto.js');

beforeEach(async () => {
    await harness.reset();
    const users: [string, string, string | null, string | null, string, string][] = [
        ['u-brad', 'brad', '+15555550101', 'did:plc:brad', 'active', '2026-09-01T00:00:00Z'],
        ['u-bradley', 'bradley', null, null, 'active', '2026-09-02T00:00:00Z'],
        ['u-gone', 'gone', '+15555550199', null, 'deactivated', '2026-09-03T00:00:00Z'],
        ['u-pct', 'b%x', null, null, 'active', '2026-09-04T00:00:00Z'],
    ];
    for (const [uid, handle, phone, did, status, createdAt] of users) {
        const sealed = await sealPii('users.phone', uid, phone);
        await harness.db.query(
            `INSERT INTO users (uid, handle, phone_hash, phone_ciphertext, bluesky_did, status, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [uid, handle, sealed.hash, sealed.ciphertext, did, status, createdAt],
        );
    }
});
afterAll(() => harness.close());

const uids = (rows: { uid: string }[]) => rows.map((r) => r.uid);

describe('classifyUserQuery', () => {
    it('reads the input by its shape', () => {
        expect(classifyUserQuery('')).toEqual({ mode: 'recent', value: '' });
        expect(classifyUserQuery('+1 (555) 555-0101')).toEqual({ mode: 'phone', value: '+15555550101' });
        expect(classifyUserQuery('did:plc:x')).toEqual({ mode: 'did', value: 'did:plc:x' });
        expect(classifyUserQuery('@Brad')).toEqual({ mode: 'handle', value: 'Brad' });
    });
});

describe('searchAdminUsers', () => {
    it('lists newest accounts first for an empty query, deactivated included', async () => {
        expect(uids(await searchAdminUsers('', 10))).toEqual(['u-pct', 'u-gone', 'u-bradley', 'u-brad']);
    });

    it('matches a handle prefix, case-insensitively', async () => {
        expect(uids(await searchAdminUsers('@BRAD', 10))).toEqual(['u-brad', 'u-bradley']);
    });

    it('treats LIKE wildcards in the input literally', async () => {
        expect(uids(await searchAdminUsers('b%', 10))).toEqual(['u-pct']);
    });

    it('puts an exact uid first', async () => {
        expect(uids(await searchAdminUsers('u-gone', 10))).toEqual(['u-gone']);
    });

    it('finds by exact phone (through the blind index) and DID', async () => {
        expect(uids(await searchAdminUsers('+1 555 555 0199', 10))).toEqual(['u-gone']);
        // A prefix of a stored number finds nothing: there is no plaintext to match.
        expect(uids(await searchAdminUsers('+1555555', 10))).toEqual([]);
        expect(uids(await searchAdminUsers('did:plc:brad', 10))).toEqual(['u-brad']);
    });
});

describe('getAdminUser / listAdminUserOrgs', () => {
    it('reads a deactivated account, with its number decrypted', async () => {
        const gone = await getAdminUser('u-gone');
        expect(gone?.status).toBe('deactivated');
        expect(gone?.phone_number).toBe('+15555550199');
        expect(await getAdminUser('u-nobody')).toBeNull();
    });

    it('lists memberships with org names', async () => {
        await harness.db.query(
            `INSERT INTO organizations (id, name, slug, owner_id, created_at)
             VALUES ('o-1', 'Vox Pop', 'voxpop', 'u-brad', now())`,
        );
        await harness.db.query(
            `INSERT INTO organization_members (org_id, uid, role, joined_at)
             VALUES ('o-1', 'u-brad', 'owner', now())`,
        );
        const orgs = await listAdminUserOrgs('u-brad');
        expect(orgs).toMatchObject([{ org_id: 'o-1', name: 'Vox Pop', role: 'owner' }]);
    });
});
