import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';
import type { OrganizationRecord, OrganizationMemberRecord } from 'shared/types/records';

/**
 * Organizations against a real Postgres.
 *
 * The centrepiece is `getOrganizationsForMember`, which is a join over the
 * membership table rather than a denormalized map on the user row; the test
 * that it stays correct across add / change / remove is what guards that.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const { postgresOrganizationDependencies: deps } = await import(
    './organizations-dependencies.js'
);
const { ConflictError } = await import('shared/errors');

beforeEach(async () => {
    await harness.reset();
    await harness.seedUsers('owner-1', 'member-1', 'member-2');
});
afterAll(() => harness.close());

function mkOrg(over: Partial<OrganizationRecord> = {}): OrganizationRecord {
    return {
        id: 'org-1',
        name: 'Acme',
        slug: 'acme',
        ownerId: 'owner-1',
        createdAt: new Date('2026-01-01T00:00:00Z'),
        domainVerified: false,
        tier: 'free',
        ...over,
    } as OrganizationRecord;
}

function mkMember(over: Partial<OrganizationMemberRecord> = {}): OrganizationMemberRecord {
    return {
        orgId: 'org-1',
        userId: 'owner-1',
        role: 'owner',
        joinedAt: new Date('2026-01-01T00:00:00Z'),
        ...over,
    } as OrganizationMemberRecord;
}

describe('createOrganizationWithOwner', () => {
    it('writes the org, the owner, and the slug reservation atomically', async () => {
        await deps.createOrganizationWithOwner(mkOrg(), mkMember());

        expect((await deps.getOrganizationById('org-1'))?.slug).toBe('acme');
        expect(await deps.getMemberRole('org-1', 'owner-1')).toBe('owner');

        // `'system'`, not the owner's uid — so an org reservation can never be
        // confused with a user's handle claim in the namespace they share.
        const { rows } = await harness.db.query<{ uid: string; org_id: string }>(
            'SELECT uid, org_id FROM handles WHERE handle = $1',
            ['acme'],
        );
        expect(rows[0]).toEqual({ uid: 'system', org_id: 'org-1' });
    });

    it('raises ConflictError when a USER already holds the slug', async () => {
        // The route pre-checks other orgs only, so a slug held by a user handle
        // can only be caught here — and it has to surface as a 409, not a 500.
        await harness.db.query(`INSERT INTO handles (handle, uid) VALUES ('acme', 'member-1')`);

        await expect(
            deps.createOrganizationWithOwner(mkOrg(), mkMember()),
        ).rejects.toBeInstanceOf(ConflictError);

        // Rolled back whole — no orphan org with nobody able to reach it.
        expect(await deps.getOrganizationById('org-1')).toBeNull();
    });

    it('raises ConflictError when another ORG already holds the slug', async () => {
        // This one is the `UNIQUE` on `organizations.slug`, not the `handles`
        // reservation.
        await deps.createOrganizationWithOwner(mkOrg(), mkMember());
        await expect(
            deps.createOrganizationWithOwner(
                mkOrg({ id: 'org-2' }),
                mkMember({ orgId: 'org-2', userId: 'member-1' }),
            ),
        ).rejects.toBeInstanceOf(ConflictError);
    });
});

describe('getOrganizationsForMember', () => {
    beforeEach(async () => {
        await deps.createOrganizationWithOwner(mkOrg(), mkMember());
        await deps.createOrganizationWithOwner(
            mkOrg({ id: 'org-2', slug: 'beta', name: 'Beta' }),
            mkMember({ orgId: 'org-2' }),
        );
    });

    it('is the collection group, as one join', async () => {
        await deps.saveMember(mkMember({ userId: 'member-1', role: 'member' }));

        const mine = await deps.getOrganizationsForMember('member-1');
        expect(mine.map((o) => o.id)).toEqual(['org-1']);

        const theirs = await deps.getOrganizationsForMember('owner-1');
        expect(theirs.map((o) => o.id).sort()).toEqual(['org-1', 'org-2']);
    });

    it('follows a removal immediately, with nothing to re-denormalize', async () => {
        // The stale-claim caveat `org-membership-sync.ts` documented — "if a sync
        // fails on member REMOVAL the user keeps a stale `orgs` claim until the
        // next membership change" — has no analogue: there is no copy to fall
        // behind.
        await deps.saveMember(mkMember({ userId: 'member-1', role: 'member' }));
        await deps.deleteMember('org-1', 'member-1');

        expect(await deps.getOrganizationsForMember('member-1')).toEqual([]);
        expect(await deps.getMemberRole('org-1', 'member-1')).toBeNull();
    });

    it('returns nothing for a non-member, and for blank input', async () => {
        expect(await deps.getOrganizationsForMember('member-2')).toEqual([]);
        expect(await deps.getOrganizationsForMember('')).toEqual([]);
    });
});

describe('updateOrganization', () => {
    beforeEach(() => deps.createOrganizationWithOwner(mkOrg(), mkMember()));

    it('leaves the reservation alone when the slug is not in the patch', async () => {
        await deps.updateOrganization('org-1', { name: 'Acme Inc' });

        expect((await deps.getOrganizationById('org-1'))?.name).toBe('Acme Inc');
        expect(await deps.getOrgName('org-1')).toBe('Acme Inc');
        const { rows } = await harness.db.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM handles',
        );
        expect(rows[0]!.n).toBe(1);
    });

    it('MOVES the reservation on a rename', async () => {
        // This path used to be a bare document update, so a rename left the old
        // slug reserved forever and never claimed the new one — the org's real
        // slug sat unreserved and claimable by a user, and the abandoned one
        // stayed permanently unclaimable.
        await deps.updateOrganization('org-1', { slug: 'acme-inc' });

        const { rows } = await harness.db.query<{ handle: string }>(
            'SELECT handle FROM handles',
        );
        expect(rows.map((r) => r.handle)).toEqual(['acme-inc']);
        expect((await deps.getOrganizationBySlug('acme-inc'))?.id).toBe('org-1');
        expect(await deps.getOrganizationBySlug('acme')).toBeNull();
    });

    it('does not release its own reservation on a no-op rename', async () => {
        await deps.updateOrganization('org-1', { slug: 'acme' });
        expect((await deps.getOrganizationBySlug('acme'))?.id).toBe('org-1');
    });

    it('raises ConflictError when the new slug is somebody else s', async () => {
        await harness.db.query(`INSERT INTO handles (handle, uid) VALUES ('taken', 'member-1')`);
        await expect(
            deps.updateOrganization('org-1', { slug: 'taken' }),
        ).rejects.toBeInstanceOf(ConflictError);
        // Rolled back — the org keeps its slug and its reservation.
        expect((await deps.getOrganizationBySlug('acme'))?.id).toBe('org-1');
    });

    it('renames an org created before reservations existed', async () => {
        // Deleting a missing row is a no-op, which is what covers the one
        // organization in production — it predates the reservation code and
        // holds no `handles` row.
        await harness.db.query('DELETE FROM handles');
        await deps.updateOrganization('org-1', { slug: 'acme-inc' });

        const { rows } = await harness.db.query<{ handle: string }>('SELECT handle FROM handles');
        expect(rows.map((r) => r.handle)).toEqual(['acme-inc']);
    });
});

describe('members and invites', () => {
    beforeEach(() => deps.createOrganizationWithOwner(mkOrg(), mkMember()));

    it('reads an unrecognised role as "not a member" rather than throwing', async () => {
        // Why `role` carries no CHECK constraint: a tolerant read must not
        // become a rejected write. See 0004.
        await harness.db.query(
            `INSERT INTO organization_members (org_id, uid, role, joined_at)
             VALUES ('org-1', 'member-1', 'viewer', now())`,
        );
        expect(await deps.getMemberRole('org-1', 'member-1')).toBeNull();
    });

    it('guards blank ids', async () => {
        expect(await deps.getMemberRole('', 'member-1')).toBeNull();
        expect(await deps.getMemberRole('org-1', '  ')).toBeNull();
        expect(await deps.listMembers('')).toEqual([]);
        expect(await deps.getOrgName('')).toBeNull();
    });

    it('maps the uid column back to the record s userId', async () => {
        await deps.saveMember(mkMember({ userId: 'member-1', role: 'member', invitedBy: 'owner-1' }));
        const members = await deps.listMembers('org-1');
        expect(members.map((m) => m.userId).sort()).toEqual(['member-1', 'owner-1']);
        expect(members.find((m) => m.userId === 'member-1')?.invitedBy).toBe('owner-1');
    });

    it('counts members', async () => {
        expect(await deps.countOrgMembers('org-1')).toBe(1);
        await deps.saveMember(mkMember({ userId: 'member-1', role: 'member' }));
        expect(await deps.countOrgMembers('org-1')).toBe(2);
        expect(await deps.countOrgMembers('org-nope')).toBe(0);
    });

    it('updates a role in place', async () => {
        await deps.saveMember(mkMember({ userId: 'member-1', role: 'member' }));
        await deps.updateMemberRole('org-1', 'member-1', 'admin');
        expect(await deps.getMemberRole('org-1', 'member-1')).toBe('admin');
    });

    it('round-trips an invite, scoped to its org, and lists pending invites by org and DID', async () => {
        const id = deps.newInviteId('org-1');
        const expiresAt = new Date('2099-02-01T00:00:00Z');
        await deps.saveInvite({
            id,
            orgId: 'org-1',
            targetDid: 'did:plc:guest1',
            targetHandle: 'guest.bsky.social',
            role: 'member',
            invitedBy: 'owner-1',
            status: 'pending',
            createdAt: new Date('2026-01-02T00:00:00Z'),
            expiresAt,
        });

        const read = await deps.getInviteById('org-1', id);
        expect(read?.targetDid).toBe('did:plc:guest1');
        expect(read?.targetHandle).toBe('guest.bsky.social');
        // Scoping is the difference between "read an invite" and "read anyone's
        // invite if you can guess an id".
        expect(await deps.getInviteById('org-2', id)).toBeNull();

        expect((await deps.listOrgInvites('org-1')).map((i) => i.id)).toEqual([id]);
        expect((await deps.listPendingInvitesForDid('did:plc:guest1', new Date('2026-01-03T00:00:00Z'))).map((i) => i.id)).toEqual([id]);
        expect(await deps.listPendingInvitesForDid('did:plc:other', new Date('2026-01-03T00:00:00Z'))).toEqual([]);

        // Wrong DID is rejected in acceptInviteTransaction.
        await expect(
            deps.acceptInviteTransaction!('org-1', id, 'member-1', 'did:plc:wrong', new Date('2026-01-03T00:00:00Z')),
        ).rejects.toThrow('different account');

        // Matching DID succeeds atomically.
        const member = await deps.acceptInviteTransaction!(
            'org-1',
            id,
            'member-1',
            'did:plc:guest1',
            new Date('2026-01-03T00:00:00Z'),
        );
        expect(member.userId).toBe('member-1');
        expect((await deps.getInviteById('org-1', id))?.status).toBe('accepted');
    });

    it('transfers ownership atomically and deletes org + releases slug', async () => {
        await deps.saveMember(mkMember({ userId: 'member-1', role: 'member' }));
        await deps.transferOwnership('org-1', 'owner-1', 'member-1');

        expect((await deps.getOrganizationById('org-1'))?.ownerId).toBe('member-1');
        expect(await deps.getMemberRole('org-1', 'owner-1')).toBe('admin');
        expect(await deps.getMemberRole('org-1', 'member-1')).toBe('owner');

        await deps.deleteOrganization('org-1');
        expect(await deps.getOrganizationById('org-1')).toBeNull();
        const { rows } = await harness.db.query<{ handle: string }>('SELECT handle FROM handles');
        expect(rows).toEqual([]);
    });

    it('mints ids without a round trip', async () => {
        expect(deps.newOrganizationId()).toMatch(/^[A-Za-z0-9]{20}$/);
        expect(deps.newInviteId('org-1')).not.toBe(deps.newInviteId('org-1'));
    });
});
