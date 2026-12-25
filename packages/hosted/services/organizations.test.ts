import { describe, it, expect } from 'vitest';
import { OrganizationService } from './organizations';
import type { OrganizationDependencies } from '../ports/organizations-dependencies';
import type {
    OrganizationRecord,
    OrganizationMemberRecord,
    OrgInviteRecord,
} from 'shared/types/records';
import { ProfileViewBasicSchema, type ProfileView } from 'shared/types/views';

const NOW = new Date('2026-11-23T12:00:00.000Z');

function makeProfile(id: string, overrides: Partial<ProfileView> = {}): ProfileView {
    return {
        id,
        handle: `user_${id}`,
        displayName: `User ${id}`,
        unreadReplyCount: 0,
        newReplierCount: 0,
        tier: 'free',
        ...overrides,
    };
}

function fakeDeps(options: { now?: Date; users?: ProfileView[] } = {}) {
    let currentNow = options.now ?? NOW;
    let orgSeq = 0;
    let inviteSeq = 0;

    const orgs = new Map<string, OrganizationRecord>();
    const members = new Map<string, OrganizationMemberRecord>();
    const invites = new Map<string, OrgInviteRecord>();
    const users = new Map<string, ProfileView>((options.users ?? []).map((u) => [u.id, u]));

    const memberKey = (orgId: string, userId: string) => `${orgId}:${userId}`;
    const inviteKey = (orgId: string, inviteId: string) => `${orgId}:${inviteId}`;

    const deps: OrganizationDependencies = {
        newOrganizationId() {
            orgSeq += 1;
            return `org-${orgSeq}`;
        },
        async saveOrganization(record) {
            orgs.set(record.id, record);
        },
        async createOrganizationWithOwner(org, owner) {
            orgs.set(org.id, org);
            members.set(memberKey(owner.orgId, owner.userId), owner);
        },
        async getOrganizationById(orgId) {
            return orgs.get(orgId) ?? null;
        },
        async getOrganizationBySlug(slug) {
            return [...orgs.values()].find((o) => o.slug === slug) ?? null;
        },
        async getOrganizationsForMember(userId) {
            const orgIds = [...members.values()].filter((m) => m.userId === userId).map((m) => m.orgId);
            return orgIds.map((id) => orgs.get(id)).filter((o): o is OrganizationRecord => o !== undefined);
        },
        async updateOrganization(orgId, updates) {
            const existing = orgs.get(orgId);
            if (existing) orgs.set(orgId, { ...existing, ...updates });
        },
        async getMemberRole(orgId, userId) {
            return members.get(memberKey(orgId, userId))?.role ?? null;
        },
        async listMembers(orgId) {
            return [...members.values()].filter((m) => m.orgId === orgId);
        },
        async saveMember(record) {
            members.set(memberKey(record.orgId, record.userId), record);
        },
        async updateMemberRole(orgId, userId, role) {
            const existing = members.get(memberKey(orgId, userId));
            if (existing) members.set(memberKey(orgId, userId), { ...existing, role });
        },
        async deleteMember(orgId, userId) {
            members.delete(memberKey(orgId, userId));
        },
        async deleteOrganization(orgId) {
            orgs.delete(orgId);
            for (const [k, m] of members) {
                if (m.orgId === orgId) members.delete(k);
            }
            for (const [k, i] of invites) {
                if (i.orgId === orgId) invites.delete(k);
            }
        },
        async transferOwnership(orgId, currentOwnerId, newOwnerId) {
            const org = orgs.get(orgId);
            if (org) orgs.set(orgId, { ...org, ownerId: newOwnerId });
            const cur = members.get(memberKey(orgId, currentOwnerId));
            if (cur) members.set(memberKey(orgId, currentOwnerId), { ...cur, role: 'admin' });
            const next = members.get(memberKey(orgId, newOwnerId));
            if (next) members.set(memberKey(orgId, newOwnerId), { ...next, role: 'owner' });
        },
        newInviteId() {
            inviteSeq += 1;
            return `inv-${inviteSeq}`;
        },
        async saveInvite(record) {
            invites.set(inviteKey(record.orgId, record.id), record);
        },
        async getInviteById(orgId, inviteId) {
            return invites.get(inviteKey(orgId, inviteId)) ?? null;
        },
        async listOrgInvites(orgId) {
            return [...invites.values()].filter((i) => i.orgId === orgId && i.status === 'pending');
        },
        async listPendingInvitesForDid(targetDid, now) {
            return [...invites.values()].filter(
                (i) => i.targetDid === targetDid && i.status === 'pending' && i.expiresAt > now,
            );
        },
        async updateInviteStatus(orgId, inviteId, status) {
            const existing = invites.get(inviteKey(orgId, inviteId));
            if (existing) invites.set(inviteKey(orgId, inviteId), { ...existing, status });
        },
        async countOrgMembers(orgId) {
            return [...members.values()].filter((m) => m.orgId === orgId).length;
        },
        async loadUser(id) {
            return users.get(id) ?? null;
        },
        async getOrgName(orgId) {
            return orgs.get(orgId)?.name ?? null;
        },
        now() {
            return currentNow;
        },
    };

    return {
        deps,
        orgs,
        members,
        invites,
        setNow(next: Date) {
            currentNow = next;
        },
    };
}

describe('OrganizationService', () => {
    describe('organization CRUD & hydration', () => {
        it('createOrganization defaults tier to free and atomically creates the owner member', async () => {
            const { deps } = fakeDeps();
            const svc = new OrganizationService(deps);

            const org = await svc.createOrganization('owner-1', {
                name: 'Morning Radio',
                slug: 'morning-radio',
            });

            expect(org.id).toBe('org-1');
            expect(org.ownerId).toBe('owner-1');
            expect(org.tier).toBe('free');
            expect(org.domainVerified).toBe(false);
            expect(org.createdAt).toEqual(NOW);
            expect(await svc.getMemberRole('org-1', 'owner-1')).toBe('owner');
        });

        it('updateOrganization filters undefined values and throws when the org does not exist', async () => {
            const { deps } = fakeDeps();
            const svc = new OrganizationService(deps);

            await expect(svc.updateOrganization('missing', { name: 'Nope' })).rejects.toThrow(
                'Organization not found',
            );

            const created = await svc.createOrganization('owner-1', {
                name: 'Old Name',
                slug: 'old-name',
                description: 'Keep me',
            });

            const updated = await svc.updateOrganization(created.id, {
                name: 'New Name',
                description: undefined,
            });

            expect(updated.name).toBe('New Name');
            expect(updated.description).toBe('Keep me');
        });

        it('getOrganization, getOrganizationBySlug, and getUserOrganizations hydrate memberCount and viewer role', async () => {
            const { deps } = fakeDeps({
                users: [makeProfile('owner-1'), makeProfile('member-2')],
            });
            const svc = new OrganizationService(deps);

            const org = await svc.createOrganization('owner-1', { name: 'Show A', slug: 'show-a' });
            await deps.saveMember({ orgId: org.id, userId: 'member-2', role: 'member', joinedAt: NOW });

            const byId = await svc.getOrganization(org.id, 'member-2');
            expect(byId).toEqual({
                record: org,
                memberCount: 2,
                currentUserRole: 'member',
            });

            const bySlug = await svc.getOrganizationBySlug('show-a', 'outsider');
            expect(bySlug).toEqual({
                record: org,
                memberCount: 2,
                currentUserRole: undefined,
            });

            expect(await svc.getOrganization('missing')).toBeNull();
            expect(await svc.getOrganizationBySlug('missing')).toBeNull();
            expect(await svc.getUserOrganizations('outsider')).toEqual([]);

            const forMember = await svc.getUserOrganizations('member-2');
            expect(forMember).toHaveLength(1);
            expect(forMember[0]?.currentUserRole).toBe('member');
        });

        it('transferOwnership swaps owner/admin roles and deleteOrganization removes the org', async () => {
            const { deps } = fakeDeps({
                users: [makeProfile('owner-1'), makeProfile('member-2')],
            });
            const svc = new OrganizationService(deps);
            const org = await svc.createOrganization('owner-1', { name: 'Show B', slug: 'show-b' });
            await deps.saveMember({ orgId: org.id, userId: 'member-2', role: 'member', joinedAt: NOW });

            await expect(svc.transferOwnership(org.id, 'owner-1', 'owner-1')).rejects.toThrow('already own');
            await expect(svc.transferOwnership(org.id, 'member-2', 'owner-1')).rejects.toThrow('Only the organization owner');
            await expect(svc.transferOwnership(org.id, 'owner-1', 'outsider')).rejects.toThrow('not a member');

            await svc.transferOwnership(org.id, 'owner-1', 'member-2');
            expect(await svc.getMemberRole(org.id, 'owner-1')).toBe('admin');
            expect(await svc.getMemberRole(org.id, 'member-2')).toBe('owner');

            await svc.deleteOrganization(org.id);
            expect(await svc.getOrganization(org.id)).toBeNull();
            await expect(svc.deleteOrganization(org.id)).rejects.toThrow('Organization not found');
        });
    });

    describe('member management', () => {
        it('enforces owner protection, and member hydration', async () => {
            const { deps } = fakeDeps({
                users: [makeProfile('owner-1'), makeProfile('user-2')],
            });
            const svc = new OrganizationService(deps);
            const org = await svc.createOrganization('owner-1', { name: 'Studio', slug: 'studio' });

            await deps.saveMember({ orgId: org.id, userId: 'user-2', role: 'member', joinedAt: NOW });
            expect(await svc.isMember(org.id, 'user-2')).toBe(true);

            await svc.updateMemberRole(org.id, 'user-2', 'admin');
            expect(await svc.getMemberRole(org.id, 'user-2')).toBe('admin');

            await expect(svc.updateMemberRole(org.id, 'owner-1', 'admin')).rejects.toThrow('Cannot change owner role');
            await expect(svc.updateMemberRole(org.id, 'ghost', 'admin')).rejects.toThrow('Member not found');

            const hydrated = await svc.getMembers(org.id);
            expect(hydrated.map((m) => [m.record.userId, m.profile.handle])).toEqual([
                ['owner-1', 'user_owner-1'],
                ['user-2', 'user_user-2'],
            ]);

            await expect(svc.removeMember(org.id, 'owner-1')).rejects.toThrow('Cannot remove the owner');
            await expect(svc.removeMember(org.id, 'ghost')).rejects.toThrow('Member not found');

            await svc.removeMember(org.id, 'user-2');
            expect(await svc.isMember(org.id, 'user-2')).toBe(false);
        });

        it("never gives members each other's private profile fields", async () => {
            const { deps } = fakeDeps({
                users: [
                    makeProfile('owner-1', {
                        phoneNumber: '+15550100',
                        lastSeenAt: NOW,
                        usageIntent: 'podcast',
                        unreadReplyCount: 3,
                        newReplierCount: 2,
                        tier: 'creator_pro',
                    }),
                ],
            });
            const svc = new OrganizationService(deps);
            const org = await svc.createOrganization('owner-1', { name: 'Studio', slug: 'studio' });

            const [member] = await svc.getMembers(org.id);

            // `strict` so any field outside the public profile fails, not only
            // the ones listed above.
            expect(() => ProfileViewBasicSchema.strict().parse(member?.profile)).not.toThrow();
            expect(JSON.stringify(member)).not.toContain('+15550100');
        });

        it('lists a deactivated member by id, so an admin can still remove them', async () => {
            // No profile for `gone-2`: `loadUser` answers null once deactivated.
            const { deps } = fakeDeps({ users: [makeProfile('owner-1')] });
            const svc = new OrganizationService(deps);
            const org = await svc.createOrganization('owner-1', { name: 'Studio', slug: 'studio' });
            await deps.saveMember({ orgId: org.id, userId: 'gone-2', role: 'member', joinedAt: NOW });

            const members = await svc.getMembers(org.id);
            expect(members.map((m) => [m.record.userId, m.profile.id, m.profile.handle])).toEqual([
                ['owner-1', 'owner-1', 'user_owner-1'],
                ['gone-2', 'gone-2', undefined],
            ]);

            await expect(svc.transferOwnership(org.id, 'owner-1', 'gone-2')).rejects.toThrow('deactivated');
            await svc.removeMember(org.id, 'gone-2');
            expect(await svc.isMember(org.id, 'gone-2')).toBe(false);
        });
    });

    describe('invites', () => {
        it('createInvite sets a 7-day expiry, prevents duplicates, and hydrateInvite resolves names', async () => {
            const { deps } = fakeDeps({
                users: [makeProfile('owner-1', { displayName: 'Alice Host' })],
            });
            const svc = new OrganizationService(deps);
            const org = await svc.createOrganization('owner-1', { name: 'Nightly Pod', slug: 'nightly-pod' });

            const invite = await svc.createInvite(org.id, {
                targetDid: 'did:plc:guest1',
                targetHandle: 'guest.bsky.social',
                role: 'member',
                invitedBy: 'owner-1',
            });

            expect(invite.status).toBe('pending');
            expect(invite.targetDid).toBe('did:plc:guest1');
            expect(invite.targetHandle).toBe('guest.bsky.social');
            expect(invite.expiresAt.getTime() - invite.createdAt.getTime()).toBe(7 * 24 * 60 * 60 * 1000);

            await expect(
                svc.createInvite(org.id, {
                    targetDid: 'did:plc:guest1',
                    role: 'member',
                    invitedBy: 'owner-1',
                }),
            ).rejects.toThrow('already pending');

            const view = await svc.getInvite(org.id, invite.id);
            expect(view).toEqual({
                record: invite,
                inviterName: 'Alice Host',
                orgName: 'Nightly Pod',
            });

            expect(await svc.listOrgInvites(org.id)).toHaveLength(1);
            expect(await svc.listInvitesForDid('did:plc:guest1')).toHaveLength(1);

            const fallbackView = await svc.hydrateInvite({
                ...invite,
                orgId: 'deleted-org',
                invitedBy: 'deleted-user',
            });
            expect(fallbackView.inviterName).toBe('Unknown User');
            expect(fallbackView.orgName).toBe('Unknown Organization');

            const prefetchedView = await svc.hydrateInvite(invite, 'Prefetched Name');
            expect(prefetchedView.orgName).toBe('Prefetched Name');
        });

        it('acceptInvite verifies callerDid, adds the member, and rejects missing/mismatched/expired invites', async () => {
            const { deps, invites, setNow } = fakeDeps();
            const svc = new OrganizationService(deps);
            const org = await svc.createOrganization('owner-1', { name: 'Pod', slug: 'pod' });

            await expect(svc.acceptInvite(org.id, 'missing', 'u-2', 'did:plc:u2')).rejects.toThrow('Invite not found');

            const invite = await svc.createInvite(org.id, {
                targetDid: 'did:plc:u2',
                targetHandle: 'u2.bsky.social',
                role: 'admin',
                invitedBy: 'owner-1',
            });

            // Wrong DID is refused.
            await expect(svc.acceptInvite(org.id, invite.id, 'u-wrong', 'did:plc:wrong')).rejects.toThrow(
                'different account',
            );

            const member = await svc.acceptInvite(org.id, invite.id, 'u-2', 'did:plc:u2');
            expect(member.role).toBe('admin');
            expect(member.invitedBy).toBe('owner-1');
            expect(invites.get(`${org.id}:${invite.id}`)?.status).toBe('accepted');

            // Re-accepting an already-accepted invite fails.
            await expect(svc.acceptInvite(org.id, invite.id, 'u-2', 'did:plc:u2')).rejects.toThrow(
                'Invite is no longer valid',
            );

            // Decline and revoke flows.
            const decInvite = await svc.createInvite(org.id, {
                targetDid: 'did:plc:u3',
                role: 'member',
                invitedBy: 'owner-1',
            });
            await expect(svc.declineInvite(org.id, decInvite.id, 'did:plc:wrong')).rejects.toThrow('different account');
            await svc.declineInvite(org.id, decInvite.id, 'did:plc:u3');
            expect(invites.get(`${org.id}:${decInvite.id}`)?.status).toBe('declined');

            const revInvite = await svc.createInvite(org.id, {
                targetDid: 'did:plc:u5',
                role: 'member',
                invitedBy: 'owner-1',
            });
            await svc.revokeInvite(org.id, revInvite.id);
            expect(invites.get(`${org.id}:${revInvite.id}`)?.status).toBe('revoked');

            // Expired invite is marked expired and rejected.
            const expInvite = await svc.createInvite(org.id, {
                targetDid: 'did:plc:u4',
                role: 'member',
                invitedBy: 'owner-1',
            });
            setNow(new Date(NOW.getTime() + 8 * 24 * 60 * 60 * 1000));
            await expect(svc.acceptInvite(org.id, expInvite.id, 'u-4', 'did:plc:u4')).rejects.toThrow(
                'Invite has expired',
            );
            expect(invites.get(`${org.id}:${expInvite.id}`)?.status).toBe('expired');
        });
    });
});
