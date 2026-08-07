import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for the organization binding's writes against the `handles`
 * namespace. Firestore is faked in-memory — the point is the transaction's
 * *semantics*, not the driver.
 *
 * `handles` is SHARED between user handles and org slugs. Creation always
 * reserved the slug transactionally, but `updateOrganization` was a bare
 * `update()` of the org doc, so a rename desynced the two: the old slug stayed
 * reserved forever and the new one was never claimed — leaving the org's live
 * slug free for a user to claim as their personal handle.
 */

const docs: Record<string, Record<string, unknown> | undefined> = {};
const setSpy = vi.fn();
const deleteSpy = vi.fn();
const updateSpy = vi.fn();
const plainUpdateSpy = vi.fn();

function docRef(collection: string, id: string) {
    return { __collection: collection, id };
}

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (name: string) => ({
            doc: (id: string) => ({
                ...docRef(name, id),
                // The non-transactional fast path writes through this.
                update: (updates: unknown) => plainUpdateSpy(docRef(name, id), updates),
                collection: (sub: string) => ({
                    doc: (subId: string) => docRef(`${name}/${id}/${sub}`, subId),
                }),
            }),
        }),
        runTransaction: async (fn: (t: unknown) => Promise<void>) =>
            fn({
                get: async (ref: { __collection: string; id: string }) => ({
                    exists: `${ref.__collection}/${ref.id}` in docs,
                    data: () => docs[`${ref.__collection}/${ref.id}`],
                }),
                set: (ref: unknown, data: unknown) => setSpy(ref, data),
                delete: (ref: unknown) => deleteSpy(ref),
                update: (ref: unknown, data: unknown) => updateSpy(ref, data),
            }),
    }),
    getAdmin: () => ({}),
    getAdminAuth: () => ({}),
    isUsingEmulator: () => false,
}));

vi.mock('./user-profile-read.js', () => ({ loadUserProfile: vi.fn() }));

process.env.LOG_LEVEL = 'silent';

const { firebaseOrganizationDependencies } = await import('./organizations-dependencies.js');
const { ConflictError } = await import('shared/errors');

/** Only `slug` is read inside the transaction; the rest of the record is irrelevant. */
function seedOrg(orgId: string, slug: string) {
    docs[`organizations/${orgId}`] = { id: orgId, slug };
}

/** A handle held by a user — `uid` is theirs and there is no `orgId`. */
function seedUserHandle(handle: string, uid: string) {
    docs[`handles/${handle}`] = { uid, createdAt: new Date() };
}

/** A handle reserved by an org — `uid: 'system'` plus the owning `orgId`. */
function seedOrgHandle(handle: string, orgId: string) {
    docs[`handles/${handle}`] = { uid: 'system', orgId, createdAt: new Date() };
}

beforeEach(() => {
    vi.clearAllMocks();
    for (const k of Object.keys(docs)) delete docs[k];
});

describe('updateOrganization — slug rename against the shared `handles` namespace', () => {
    it('claims the new slug and releases the old one in one transaction', async () => {
        seedOrg('org-1', 'old-slug');
        seedOrgHandle('old-slug', 'org-1');

        await firebaseOrganizationDependencies.updateOrganization('org-1', { slug: 'new-slug' });

        // The new slug is reserved to this org, tagged `system` so it can't be
        // confused with a user handle.
        expect(setSpy).toHaveBeenCalledWith(
            expect.objectContaining(docRef('handles', 'new-slug')),
            expect.objectContaining({ uid: 'system', orgId: 'org-1' }),
        );
        // The abandoned slug goes back into circulation.
        expect(deleteSpy).toHaveBeenCalledWith(
            expect.objectContaining(docRef('handles', 'old-slug')),
        );
        // …and the org doc itself still gets written.
        expect(updateSpy).toHaveBeenCalledWith(
            expect.objectContaining(docRef('organizations', 'org-1')),
            { slug: 'new-slug' },
        );
    });

    it('rejects a rename onto a slug already held by a USER handle', async () => {
        seedOrg('org-1', 'old-slug');
        seedOrgHandle('old-slug', 'org-1');
        seedUserHandle('brad', 'u-brad');

        await expect(
            firebaseOrganizationDependencies.updateOrganization('org-1', { slug: 'brad' }),
        ).rejects.toThrow(ConflictError);

        // Nothing is written — the org keeps its old slug AND its reservation.
        expect(setSpy).not.toHaveBeenCalled();
        expect(deleteSpy).not.toHaveBeenCalled();
        expect(updateSpy).not.toHaveBeenCalled();
    });

    it('rejects a rename onto a slug held by ANOTHER org', async () => {
        seedOrg('org-1', 'old-slug');
        seedOrgHandle('taken', 'org-2');

        await expect(
            firebaseOrganizationDependencies.updateOrganization('org-1', { slug: 'taken' }),
        ).rejects.toThrow(ConflictError);
        expect(updateSpy).not.toHaveBeenCalled();
    });

    // The regression that motivated the guard: without the same-slug check, a
    // no-op rename would delete the org's own live reservation.
    it('does not release its own reservation on a no-op rename', async () => {
        seedOrg('org-1', 'same');
        seedOrgHandle('same', 'org-1');

        await firebaseOrganizationDependencies.updateOrganization('org-1', {
            slug: 'same',
            name: 'Renamed Co',
        });

        expect(deleteSpy).not.toHaveBeenCalled();
        expect(setSpy).not.toHaveBeenCalled();
        expect(updateSpy).toHaveBeenCalledWith(
            expect.objectContaining(docRef('organizations', 'org-1')),
            { slug: 'same', name: 'Renamed Co' },
        );
    });

    // Orgs created before the reservation existed have no `handles` doc. The
    // rename must still succeed and claim the new slug going forward.
    it('renames a legacy org whose old slug was never reserved', async () => {
        seedOrg('org-legacy', 'unreserved');

        await firebaseOrganizationDependencies.updateOrganization('org-legacy', {
            slug: 'now-reserved',
        });

        expect(setSpy).toHaveBeenCalledWith(
            expect.objectContaining(docRef('handles', 'now-reserved')),
            expect.objectContaining({ uid: 'system', orgId: 'org-legacy' }),
        );
        // Delete of a missing doc is a Firestore no-op, but we still issue it.
        expect(deleteSpy).toHaveBeenCalledWith(
            expect.objectContaining(docRef('handles', 'unreserved')),
        );
    });

    it('skips the transaction entirely when no slug is in the update', async () => {
        seedOrg('org-1', 'acme');

        await firebaseOrganizationDependencies.updateOrganization('org-1', {
            name: 'Acme Renamed',
            billingEmail: 'billing@acme.com',
        });

        expect(plainUpdateSpy).toHaveBeenCalledWith(
            expect.objectContaining(docRef('organizations', 'org-1')),
            { name: 'Acme Renamed', billingEmail: 'billing@acme.com' },
        );
        // No handle churn for a non-slug update.
        expect(setSpy).not.toHaveBeenCalled();
        expect(deleteSpy).not.toHaveBeenCalled();
    });
});

describe('createOrganizationWithOwner — slug reservation', () => {
    const org = {
        id: 'org-new',
        slug: 'brand-new',
        name: 'Brand New',
        ownerId: 'u-1',
        createdAt: new Date(),
        domainVerified: false,
        tier: 'business' as const,
    };
    const owner = {
        orgId: 'org-new',
        userId: 'u-1',
        role: 'owner' as const,
        joinedAt: new Date(),
    };

    it('writes the org, the owner member, and the slug reservation atomically', async () => {
        await firebaseOrganizationDependencies.createOrganizationWithOwner(org, owner);

        expect(setSpy).toHaveBeenCalledWith(
            expect.objectContaining(docRef('organizations', 'org-new')),
            org,
        );
        expect(setSpy).toHaveBeenCalledWith(
            expect.objectContaining(docRef('organizations/org-new/members', 'u-1')),
            owner,
        );
        expect(setSpy).toHaveBeenCalledWith(
            expect.objectContaining(docRef('handles', 'brand-new')),
            expect.objectContaining({ uid: 'system', orgId: 'org-new' }),
        );
    });

    // Previously a bare `Error`, which the route could not distinguish from a
    // genuine fault — so a slug held by a user 500'd instead of 409'ing.
    it('throws ConflictError when the slug is held by a user handle', async () => {
        seedUserHandle('brand-new', 'u-someone-else');

        await expect(
            firebaseOrganizationDependencies.createOrganizationWithOwner(org, owner),
        ).rejects.toThrow(ConflictError);

        expect(setSpy).not.toHaveBeenCalled();
    });
});
