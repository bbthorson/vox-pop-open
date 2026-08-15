import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Coverage ported from `functions/src/triggers/organizations.test.ts`, which was
 * deleted when `onOrgMembershipChanged` folded into the BFF (Phase A step 2 of
 * `specs/future/cloudflare-migration.md`).
 *
 * Every behaviour the trigger's suite pinned is asserted here, with one
 * deliberate change: `viewer` is no longer an accepted role. See the
 * "rejects viewer" case for why.
 */

const collectionGroupGet = vi.fn();
const collectionGroupWhere = vi.fn(() => ({ get: collectionGroupGet }));
const userDocGet = vi.fn();
const userDocUpdate = vi.fn().mockResolvedValue(undefined);

const getUser = vi.fn();
const setCustomUserClaims = vi.fn().mockResolvedValue(undefined);

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collectionGroup: (name: string) => {
            if (name !== 'members') throw new Error(`Unexpected collectionGroup: ${name}`);
            return { where: collectionGroupWhere };
        },
        collection: (name: string) => {
            if (name !== 'users') throw new Error(`Unexpected collection: ${name}`);
            return { doc: () => ({ get: userDocGet, update: userDocUpdate }) };
        },
    }),
    getAdminAuth: () => ({ getUser, setCustomUserClaims }),
}));

const loggerError = vi.fn();
const loggerWarn = vi.fn();
vi.mock('../../../lib/logger.js', () => ({
    logger: {
        info: vi.fn(),
        debug: vi.fn(),
        warn: (...args: unknown[]) => loggerWarn(...args),
        error: (...args: unknown[]) => loggerError(...args),
    },
}));

const { syncOrgMembership } = await import('./org-membership-sync.js');

/**
 * A membership doc as the collectionGroup query returns it.
 *
 * `pathOrgId` is the authoritative id (derived from the document path); `body`
 * is the client-writable document data. Keeping them separate is the whole
 * point of several tests below.
 */
function membershipDoc(opts: {
    pathOrgId: string | undefined;
    body: Record<string, unknown>;
    grandparentCollection?: string | null;
}) {
    const { pathOrgId, body, grandparentCollection = 'organizations' } = opts;
    const orgDoc =
        pathOrgId === undefined ? null : { id: pathOrgId, parent: { id: grandparentCollection } };
    return { data: () => body, ref: { parent: { parent: orgDoc } } };
}

beforeEach(() => {
    collectionGroupGet.mockReset();
    userDocGet.mockReset();
    userDocUpdate.mockClear();
    getUser.mockReset();
    setCustomUserClaims.mockClear();
    setCustomUserClaims.mockResolvedValue(undefined);
    loggerError.mockClear();
    loggerWarn.mockClear();

    // Happy-path defaults; individual tests override.
    userDocGet.mockResolvedValue({ exists: true });
    getUser.mockResolvedValue({ customClaims: {} });
    collectionGroupGet.mockResolvedValue({ docs: [] });
});

describe('syncOrgMembership — membership map', () => {
    it('rebuilds the map from every membership and mirrors it into custom claims', async () => {
        collectionGroupGet.mockResolvedValue({
            docs: [
                membershipDoc({ pathOrgId: 'org-a', body: { role: 'owner' } }),
                membershipDoc({ pathOrgId: 'org-b', body: { role: 'member' } }),
            ],
        });

        await syncOrgMembership('user-1');

        expect(userDocUpdate).toHaveBeenCalledWith({
            orgMemberships: { 'org-a': 'owner', 'org-b': 'member' },
        });
        expect(setCustomUserClaims).toHaveBeenCalledWith('user-1', {
            currentOrg: null,
            orgs: { 'org-a': 'owner', 'org-b': 'member' },
        });
    });

    it('queries memberships by the userId being synced', async () => {
        await syncOrgMembership('user-7');
        expect(collectionGroupWhere).toHaveBeenCalledWith('userId', '==', 'user-7');
    });

    it.each(['owner', 'admin', 'member'])('accepts the known role %s', async (role) => {
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: 'org-a', body: { role } })],
        });
        await syncOrgMembership('user-1');
        expect(userDocUpdate).toHaveBeenCalledWith({ orgMemberships: { 'org-a': role } });
    });

    it('rejects viewer, which the schema does not permit', async () => {
        // The trigger this replaced kept a hand-written VALID_ROLES set that
        // included 'viewer', but `UserRecordSchema.orgMemberships` is
        // enum(['owner','admin','member']) — so a viewer membership wrote a map
        // that fails validation on the next read. The allow-list is now derived
        // from that schema, which is what closes the gap.
        collectionGroupGet.mockResolvedValue({
            docs: [
                membershipDoc({ pathOrgId: 'org-a', body: { role: 'viewer' } }),
                membershipDoc({ pathOrgId: 'org-b', body: { role: 'member' } }),
            ],
        });

        await syncOrgMembership('user-1');

        expect(userDocUpdate).toHaveBeenCalledWith({ orgMemberships: { 'org-b': 'member' } });
    });

    it('drops memberships carrying a role outside the allow-list', async () => {
        // A client that can write its own member doc must not be able to invent
        // a privileged role and have it mirrored into auth claims.
        collectionGroupGet.mockResolvedValue({
            docs: [
                membershipDoc({ pathOrgId: 'org-a', body: { role: 'superadmin' } }),
                membershipDoc({ pathOrgId: 'org-b', body: { role: 'OWNER' } }),
                membershipDoc({ pathOrgId: 'org-c', body: { role: 'member' } }),
            ],
        });

        await syncOrgMembership('user-1');

        expect(userDocUpdate).toHaveBeenCalledWith({ orgMemberships: { 'org-c': 'member' } });
    });

    it('drops memberships with a missing or empty role', async () => {
        collectionGroupGet.mockResolvedValue({
            docs: [
                membershipDoc({ pathOrgId: 'org-a', body: {} }),
                membershipDoc({ pathOrgId: 'org-b', body: { role: '' } }),
            ],
        });
        await syncOrgMembership('user-1');
        expect(userDocUpdate).toHaveBeenCalledWith({ orgMemberships: {} });
    });

    it('is a no-op for a blank userId rather than querying', async () => {
        await syncOrgMembership('   ');
        expect(collectionGroupGet).not.toHaveBeenCalled();
        expect(setCustomUserClaims).not.toHaveBeenCalled();
    });
});

describe('syncOrgMembership — the orgId must come from the path', () => {
    it('keys the map by the document path, ignoring a conflicting orgId in the body', async () => {
        // The body is client-writable; the path is structural. Trusting
        // `data.orgId` would let a member of org-a grant itself a role in
        // org-victim just by writing that string into its own doc.
        collectionGroupGet.mockResolvedValue({
            docs: [
                membershipDoc({
                    pathOrgId: 'org-a',
                    body: { role: 'owner', orgId: 'org-victim' },
                }),
            ],
        });

        await syncOrgMembership('user-1');

        expect(userDocUpdate).toHaveBeenCalledWith({ orgMemberships: { 'org-a': 'owner' } });
        expect(setCustomUserClaims.mock.calls[0][1].orgs).not.toHaveProperty('org-victim');
    });

    it('ignores a `members` subcollection that does not hang off `organizations`', async () => {
        // The collectionGroup query matches EVERY collection named "members" in
        // the database, so an unrelated `teams/{id}/members/{uid}` doc would
        // otherwise pollute the org map.
        collectionGroupGet.mockResolvedValue({
            docs: [
                membershipDoc({
                    pathOrgId: 'team-1',
                    body: { role: 'owner' },
                    grandparentCollection: 'teams',
                }),
                membershipDoc({ pathOrgId: 'org-a', body: { role: 'member' } }),
            ],
        });

        await syncOrgMembership('user-1');

        expect(userDocUpdate).toHaveBeenCalledWith({ orgMemberships: { 'org-a': 'member' } });
    });

    it('survives a root-level `members` collection with no parent document', async () => {
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: undefined, body: { role: 'owner' } })],
        });

        await syncOrgMembership('user-1');

        expect(userDocUpdate).toHaveBeenCalledWith({ orgMemberships: {} });
        expect(loggerError).not.toHaveBeenCalled();
    });
});

describe('syncOrgMembership — custom claims', () => {
    it('keeps currentOrg when the user is still a member of it', async () => {
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: 'org-a', body: { role: 'admin' } })],
        });
        getUser.mockResolvedValue({ customClaims: { currentOrg: 'org-a' } });

        await syncOrgMembership('user-1');

        expect(setCustomUserClaims).toHaveBeenCalledWith('user-1', {
            currentOrg: 'org-a',
            orgs: { 'org-a': 'admin' },
        });
    });

    it('clears currentOrg once that membership is gone', async () => {
        // Removal path: the user was booted from org-a, so the stale currentOrg
        // pointer must not survive in their claims.
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: 'org-b', body: { role: 'member' } })],
        });
        getUser.mockResolvedValue({ customClaims: { currentOrg: 'org-a' } });

        await syncOrgMembership('user-1');

        expect(setCustomUserClaims).toHaveBeenCalledWith('user-1', {
            currentOrg: null,
            orgs: { 'org-b': 'member' },
        });
    });

    it('preserves unrelated claims already on the user', async () => {
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: 'org-a', body: { role: 'owner' } })],
        });
        getUser.mockResolvedValue({
            customClaims: { currentOrg: 'org-a', stripeRole: 'pro' },
        });

        await syncOrgMembership('user-1');

        expect(setCustomUserClaims).toHaveBeenCalledWith('user-1', {
            stripeRole: 'pro',
            currentOrg: 'org-a',
            orgs: { 'org-a': 'owner' },
        });
    });

    it("still syncs claims when the user's Firestore doc is missing", async () => {
        userDocGet.mockResolvedValue({ exists: false });
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: 'org-a', body: { role: 'owner' } })],
        });

        await syncOrgMembership('user-1');

        expect(userDocUpdate).not.toHaveBeenCalled();
        expect(setCustomUserClaims).toHaveBeenCalledTimes(1);
        expect(loggerWarn).toHaveBeenCalled();
    });

    it('skips the claims write when there is no auth user', async () => {
        getUser.mockRejectedValue(new Error('no such user'));
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: 'org-a', body: { role: 'owner' } })],
        });

        await syncOrgMembership('user-1');

        expect(userDocUpdate).toHaveBeenCalledTimes(1);
        expect(setCustomUserClaims).not.toHaveBeenCalled();
    });
});

describe('syncOrgMembership — failure handling', () => {
    it('logs and swallows a query failure instead of rejecting', async () => {
        // The membership write has already committed by the time this runs, so
        // rejecting would fail the caller's request for something that did
        // happen. Derived state repairs on the next successful sync.
        collectionGroupGet.mockRejectedValue(new Error('firestore unavailable'));

        await expect(syncOrgMembership('user-1')).resolves.toBeUndefined();
        expect(loggerError).toHaveBeenCalled();
    });

    it('logs and swallows a claims-write failure', async () => {
        collectionGroupGet.mockResolvedValue({
            docs: [membershipDoc({ pathOrgId: 'org-a', body: { role: 'owner' } })],
        });
        setCustomUserClaims.mockRejectedValueOnce(new Error('auth unavailable'));

        await expect(syncOrgMembership('user-1')).resolves.toBeUndefined();
        expect(loggerError).toHaveBeenCalled();
    });
});
