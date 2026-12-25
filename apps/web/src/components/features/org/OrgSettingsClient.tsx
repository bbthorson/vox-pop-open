'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, Building2, ExternalLink, Mail, Shield, Trash2, UserMinus, UserPlus } from 'lucide-react';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Textarea } from '@vox-pop/ui/components/ui/textarea';
import { Label } from '@vox-pop/ui/components/ui/label';
import { Badge } from '@vox-pop/ui/components/ui/badge';
import { orgSettingsKey, useOrgSettings } from '@/hooks/use-org-settings';
import { OrgAtmosphereGroupCard } from './OrgAtmosphereGroupCard';

export interface OrgSettingsInitialOrg {
    id: string;
    name: string;
    slug: string;
    description?: string;
    websiteUrl?: string;
    avatarUrl?: string;
    role: 'owner' | 'admin' | 'member';
}

interface MemberItem {
    record: {
        orgId: string;
        userId: string;
        role: 'owner' | 'admin' | 'member';
        joinedAt: string;
    };
    profile: {
        id: string;
        handle?: string;
        displayName?: string;
        avatarUrl?: string;
        bluesky?: { handle: string; did: string };
    };
}

/**
 * True for a member whose account was deactivated: their membership stays, but
 * the API has no profile to send, only the id. Every live member joined through
 * an invite to their AT Protocol account, so a live profile always has a name.
 */
function isDeactivated(m: MemberItem): boolean {
    return !m.profile.displayName && !m.profile.handle && !m.profile.bluesky;
}

function memberLabel(m: MemberItem): string {
    if (isDeactivated(m)) return 'Deactivated account';
    return m.profile.displayName || m.profile.handle || m.record.userId;
}

interface InviteItem {
    record: {
        id: string;
        orgId: string;
        targetDid: string;
        targetHandle?: string;
        role: 'admin' | 'member';
        status: string;
        expiresAt: string;
    };
    inviterName?: string;
    orgName: string;
}

export default function OrgSettingsClient({
    org,
    currentUserId,
}: {
    org: OrgSettingsInitialOrg;
    currentUserId: string;
}) {
    const router = useRouter();
    const api = useAuthenticatedApi();
    const queryClient = useQueryClient();

    const isOwner = org.role === 'owner';
    const isAdmin = isOwner || org.role === 'admin';

    // Profile state
    const [name, setName] = useState(org.name);
    const [slug, setSlug] = useState(org.slug);
    const [description, setDescription] = useState(org.description ?? '');
    const [websiteUrl, setWebsiteUrl] = useState(org.websiteUrl ?? '');
    const [savingProfile, setSavingProfile] = useState(false);

    // Members & invites state
    const [members, setMembers] = useState<MemberItem[]>([]);
    const [invites, setInvites] = useState<InviteItem[]>([]);
    const [loadingRoster, setLoadingRoster] = useState(true);
    const [inviteIdentifier, setInviteIdentifier] = useState('');
    const [inviteRole, setInviteRole] = useState<'member' | 'admin'>('member');
    const [sendingInvite, setSendingInvite] = useState(false);

    // Org settings (unlisting)
    const { data: orgSettings } = useOrgSettings(org.id);
    const [savingUnlisting, setSavingUnlisting] = useState(false);

    // Danger zone state
    const [transferTargetId, setTransferTargetId] = useState('');
    const [transferring, setTransferring] = useState(false);
    const [deleteConfirmSlug, setDeleteConfirmSlug] = useState('');
    const [deleting, setDeleting] = useState(false);
    const [groupLinked, setGroupLinked] = useState(false);
    const [deleteGroupPrompts, setDeleteGroupPrompts] = useState(false);
    const [leaving, setLeaving] = useState(false);

    const fetchRoster = useCallback(async () => {
        const [memberList, inviteList] = await Promise.all([
            api.getData<MemberItem[]>(`/organizations/${encodeURIComponent(org.id)}/members`),
            isAdmin
                ? api
                      .getData<InviteItem[]>(`/organizations/${encodeURIComponent(org.id)}/invites`)
                      .catch(() => [])
                : Promise.resolve([]),
        ]);
        return { memberList, inviteList };
    }, [api, isAdmin, org.id]);

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            try {
                const { memberList, inviteList } = await fetchRoster();
                if (!cancelled) {
                    setMembers(memberList);
                    setInvites(inviteList);
                }
            } catch (err) {
                if (!cancelled) {
                    toast.error(err instanceof Error ? err.message : 'Could not load members');
                }
            } finally {
                if (!cancelled) {
                    setLoadingRoster(false);
                }
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [fetchRoster]);

    const handleSaveProfile = async (e: React.FormEvent) => {
        e.preventDefault();
        setSavingProfile(true);
        try {
            const trimmedSlug = slug.trim().toLowerCase();
            await api.patchData(`/organizations/${encodeURIComponent(org.id)}`, {
                name: name.trim(),
                slug: trimmedSlug,
                description: description.trim() || undefined,
                websiteUrl: websiteUrl.trim() || undefined,
            });
            toast.success('Organization profile saved');
            if (trimmedSlug !== org.slug) {
                router.replace(`/orgs/${encodeURIComponent(trimmedSlug)}/settings`);
            } else {
                router.refresh();
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not save profile');
        } finally {
            setSavingProfile(false);
        }
    };

    const handleRoleChange = async (userId: string, nextRole: 'admin' | 'member') => {
        try {
            await api.patchData(`/organizations/${encodeURIComponent(org.id)}/members/${encodeURIComponent(userId)}`, {
                role: nextRole,
            });
            setMembers((prev) =>
                prev.map((m) => (m.record.userId === userId ? { ...m, record: { ...m.record, role: nextRole } } : m)),
            );
            toast.success('Member role updated');
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not update role');
        }
    };

    const handleRemoveMember = async (userId: string) => {
        try {
            await api.deleteData(`/organizations/${encodeURIComponent(org.id)}/members/${encodeURIComponent(userId)}`);
            setMembers((prev) => prev.filter((m) => m.record.userId !== userId));
            toast.success('Member removed');
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not remove member');
        }
    };

    const handleCreateInvite = async (e: React.FormEvent) => {
        e.preventDefault();
        const identifier = inviteIdentifier.trim();
        if (!identifier) return;

        setSendingInvite(true);
        try {
            const created = await api.postData<InviteItem>(
                `/organizations/${encodeURIComponent(org.id)}/invites`,
                { identifier, role: inviteRole },
            );
            setInvites((prev) => [created, ...prev]);
            setInviteIdentifier('');
            toast.success(`Invite sent to ${created.record.targetHandle ? `@${created.record.targetHandle}` : created.record.targetDid}`);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not send invite');
        } finally {
            setSendingInvite(false);
        }
    };

    const handleRevokeInvite = async (inviteId: string) => {
        try {
            await api.deleteData(`/organizations/${encodeURIComponent(org.id)}/invites/${encodeURIComponent(inviteId)}`);
            setInvites((prev) => prev.filter((inv) => inv.record.id !== inviteId));
            toast.success('Invite revoked');
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not revoke invite');
        }
    };

    const handleToggleUnlisting = async (allowMemberUnlisting: boolean) => {
        setSavingUnlisting(true);
        try {
            const stored = await api.patchData(`/organizations/${encodeURIComponent(org.id)}/settings`, {
                allowMemberUnlisting,
            });
            queryClient.setQueryData(orgSettingsKey(org.id), stored);
            toast.success(
                allowMemberUnlisting ? 'Members can now unlist org prompts' : 'Org prompts stay listed',
            );
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not save setting');
        } finally {
            setSavingUnlisting(false);
        }
    };

    const handleLeaveOrg = async () => {
        setLeaving(true);
        try {
            await api.deleteData(
                `/organizations/${encodeURIComponent(org.id)}/members/${encodeURIComponent(currentUserId)}`,
            );
            toast.success(`Left ${org.name}`);
            router.push('/');
            router.refresh();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not leave organization');
        } finally {
            setLeaving(false);
        }
    };

    const handleTransferOwnership = async () => {
        if (!transferTargetId) return;
        setTransferring(true);
        try {
            await api.postData(`/organizations/${encodeURIComponent(org.id)}/transfer-ownership`, {
                newOwnerUserId: transferTargetId,
            });
            toast.success('Ownership transferred');
            router.refresh();
            const { memberList, inviteList } = await fetchRoster();
            setMembers(memberList);
            setInvites(inviteList);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not transfer ownership');
        } finally {
            setTransferring(false);
        }
    };

    const handleDeleteOrg = async () => {
        if (deleteConfirmSlug.trim().toLowerCase() !== org.slug.toLowerCase()) return;
        setDeleting(true);
        try {
            const query = groupLinked && deleteGroupPrompts ? '?groupPrompts=delete' : '';
            await api.deleteData(`/organizations/${encodeURIComponent(org.id)}${query}`);
            toast.success(`Deleted ${org.name}`);
            router.push('/');
            router.refresh();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not delete organization');
        } finally {
            setDeleting(false);
        }
    };

    // The API refuses to hand an org to a deactivated account, so don't offer it.
    const transferTargets = members.filter((m) => m.record.userId !== currentUserId && !isDeactivated(m));
    const publicProfileUrl = `${APP_CONFIG.PUBLIC_BASE_URL}/@${org.slug}`;

    return (
        <div className="space-y-8">
            <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                    <Link
                        href={`/?org=${encodeURIComponent(org.id)}`}
                        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
                    >
                        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                        Back to {org.name}
                    </Link>
                    <a
                        href={publicProfileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    >
                        Public page
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                </div>
                <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-full border border-border bg-secondary">
                        <Building2 className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                    </div>
                    <div>
                        <div className="flex items-center gap-2">
                            <h1 className="text-xl font-semibold tracking-tight text-foreground">{org.name}</h1>
                            <Badge variant="secondary" className="capitalize">
                                {org.role}
                            </Badge>
                        </div>
                        <p className="text-sm text-muted-foreground">@{org.slug}</p>
                    </div>
                </div>
            </div>

            <hr className="border-border" />

            {/* Profile section */}
            <section className="space-y-4">
                <div>
                    <h2 className="text-base font-medium text-foreground">Organization profile</h2>
                    <p className="text-sm text-muted-foreground">
                        Shown on your public team page and capture screens.
                    </p>
                </div>
                <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-4">
                    <div className="space-y-2">
                        <Label htmlFor="org-edit-name">Name</Label>
                        <Input
                            id="org-edit-name"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            disabled={!isAdmin || savingProfile}
                            maxLength={100}
                            required
                        />
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="org-edit-slug">Handle</Label>
                        <div className="flex items-center gap-2">
                            <span className="text-sm text-muted-foreground">@</span>
                            <Input
                                id="org-edit-slug"
                                value={slug}
                                onChange={(e) => setSlug(e.target.value.toLowerCase())}
                                disabled={!isAdmin || savingProfile}
                                maxLength={30}
                                required
                            />
                        </div>
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="org-edit-description">Description</Label>
                        <Textarea
                            id="org-edit-description"
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            disabled={!isAdmin || savingProfile}
                            rows={3}
                            maxLength={500}
                        />
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="org-edit-website">Website</Label>
                        <Input
                            id="org-edit-website"
                            type="url"
                            value={websiteUrl}
                            onChange={(e) => setWebsiteUrl(e.target.value)}
                            disabled={!isAdmin || savingProfile}
                            placeholder="https://example.com"
                        />
                    </div>
                    {isAdmin && (
                        <Button type="submit" size="sm" isLoading={savingProfile}>
                            {savingProfile ? 'Saving…' : 'Save profile'}
                        </Button>
                    )}
                </form>
            </section>

            <hr className="border-border" />

            {/* Prompt settings */}
            {isAdmin && (
                <>
                    <section className="space-y-4">
                        <div>
                            <h2 className="text-base font-medium text-foreground">Prompt settings</h2>
                            <p className="text-sm text-muted-foreground">
                                Controls how team prompts behave on your public organization page.
                            </p>
                        </div>
                        <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-4">
                            <div className="space-y-0.5">
                                <Label htmlFor="org-allow-unlisting-switch" className="text-sm font-medium">
                                    Allow members to unlist prompts
                                </Label>
                                <p className="text-xs text-muted-foreground">
                                    When off, every organization prompt stays listed on @{org.slug}.
                                </p>
                            </div>
                            <input
                                id="org-allow-unlisting-switch"
                                type="checkbox"
                                className="h-4 w-4 accent-primary"
                                checked={orgSettings?.allowMemberUnlisting ?? false}
                                disabled={!orgSettings || savingUnlisting}
                                onChange={(e) => void handleToggleUnlisting(e.target.checked)}
                            />
                        </div>
                    </section>
                    <hr className="border-border" />
                </>
            )}

            {/* Members & Invites */}
            <section className="space-y-5">
                <div>
                    <h2 className="text-base font-medium text-foreground">Members</h2>
                    <p className="text-sm text-muted-foreground">
                        Every member hears replies to organization prompts and shares team notes.
                    </p>
                </div>

                {loadingRoster ? (
                    <p className="text-sm text-muted-foreground">Loading members…</p>
                ) : (
                    <div className="divide-y divide-border rounded-lg border border-border">
                        {members.map((m) => {
                            const label = memberLabel(m);
                            const sub = m.profile.bluesky?.handle
                                ? `@${m.profile.bluesky.handle}`
                                : m.profile.handle
                                  ? `@${m.profile.handle}`
                                  : m.record.userId;
                            const canManage = isAdmin && m.record.role !== 'owner' && m.record.userId !== currentUserId;
                            return (
                                <div key={m.record.userId} className="flex items-center justify-between gap-3 p-3">
                                    <div className="min-w-0">
                                        <p className="truncate text-sm font-medium text-foreground">
                                            {label}
                                            {m.record.userId === currentUserId && (
                                                <span className="ml-1.5 text-xs text-muted-foreground">(you)</span>
                                            )}
                                        </p>
                                        <p className="truncate text-xs text-muted-foreground">{sub}</p>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        {canManage ? (
                                            <>
                                                <select
                                                    aria-label={`Role for ${label}`}
                                                    value={m.record.role}
                                                    onChange={(e) =>
                                                        void handleRoleChange(
                                                            m.record.userId,
                                                            e.target.value as 'admin' | 'member',
                                                        )
                                                    }
                                                    className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                                                >
                                                    <option value="member">Member</option>
                                                    <option value="admin">Admin</option>
                                                </select>
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="sm"
                                                    aria-label={`Remove ${label}`}
                                                    onClick={() => void handleRemoveMember(m.record.userId)}
                                                >
                                                    <UserMinus className="h-4 w-4 text-destructive" aria-hidden="true" />
                                                </Button>
                                            </>
                                        ) : (
                                            <Badge variant="outline" className="capitalize">
                                                {m.record.role}
                                            </Badge>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}

                {isAdmin && (
                    <div className="space-y-4 pt-2">
                        <form onSubmit={(e) => void handleCreateInvite(e)} className="space-y-3">
                            <Label htmlFor="org-invite-identifier">Invite by Bluesky handle or DID</Label>
                            <div className="flex flex-col gap-2 sm:flex-row">
                                <Input
                                    id="org-invite-identifier"
                                    value={inviteIdentifier}
                                    onChange={(e) => setInviteIdentifier(e.target.value)}
                                    placeholder="alice.bsky.social or did:plc:…"
                                    className="flex-1"
                                    disabled={sendingInvite}
                                />
                                <select
                                    aria-label="Invite role"
                                    value={inviteRole}
                                    onChange={(e) => setInviteRole(e.target.value as 'admin' | 'member')}
                                    className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground"
                                    disabled={sendingInvite}
                                >
                                    <option value="member">Member</option>
                                    <option value="admin">Admin</option>
                                </select>
                                <Button type="submit" isLoading={sendingInvite}>
                                    <UserPlus className="mr-1.5 h-4 w-4" aria-hidden="true" />
                                    {sendingInvite ? 'Sending…' : 'Invite'}
                                </Button>
                            </div>
                        </form>

                        {invites.length > 0 && (
                            <div className="space-y-2">
                                <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                                    Pending invitations
                                </h3>
                                <div className="divide-y divide-border rounded-lg border border-border">
                                    {invites.map((inv) => (
                                        <div key={inv.record.id} className="flex items-center justify-between gap-3 p-3">
                                            <div className="flex min-w-0 items-center gap-2.5">
                                                <Mail className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                                                <div className="min-w-0">
                                                    <p className="truncate text-sm font-medium text-foreground">
                                                        {inv.record.targetHandle
                                                            ? `@${inv.record.targetHandle}`
                                                            : inv.record.targetDid}
                                                    </p>
                                                    <p className="text-xs text-muted-foreground capitalize">
                                                        {inv.record.role}
                                                    </p>
                                                </div>
                                            </div>
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => void handleRevokeInvite(inv.record.id)}
                                            >
                                                Revoke
                                            </Button>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </section>

            <hr className="border-border" />

            <OrgAtmosphereGroupCard
                orgId={org.id}
                orgName={org.name}
                isAdmin={isAdmin}
                isOwner={isOwner}
                onLinkedChange={setGroupLinked}
            />

            {/* Danger zone */}
            <section className="space-y-4">
                <h2 className="text-base font-medium text-destructive">Danger zone</h2>

                {!isOwner && (
                    <div className="flex items-center justify-between gap-4 rounded-lg border border-destructive/30 p-4">
                        <div>
                            <p className="text-sm font-medium text-foreground">Leave organization</p>
                            <p className="text-xs text-muted-foreground">
                                You will immediately lose access to {org.name}&apos;s prompts, replies, and shared notes.
                            </p>
                        </div>
                        <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            isLoading={leaving}
                            onClick={() => void handleLeaveOrg()}
                        >
                            {leaving ? 'Leaving…' : 'Leave'}
                        </Button>
                    </div>
                )}

                {isOwner && transferTargets.length > 0 && (
                    <div className="space-y-3 rounded-lg border border-border p-4">
                        <div className="flex items-center gap-2">
                            <Shield className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                            <p className="text-sm font-medium text-foreground">Transfer ownership</p>
                        </div>
                        <p className="text-xs text-muted-foreground">
                            Promote another member to owner. Your role will become admin.
                        </p>
                        <div className="flex flex-col gap-2 sm:flex-row">
                            <select
                                aria-label="New organization owner"
                                value={transferTargetId}
                                onChange={(e) => setTransferTargetId(e.target.value)}
                                className="h-9 flex-1 rounded-md border border-input bg-background px-3 text-sm text-foreground"
                            >
                                <option value="">Select a member…</option>
                                {transferTargets.map((m) => (
                                    <option key={m.record.userId} value={m.record.userId}>
                                        {memberLabel(m)} ({m.record.role})
                                    </option>
                                ))}
                            </select>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={!transferTargetId}
                                isLoading={transferring}
                                onClick={() => void handleTransferOwnership()}
                            >
                                {transferring ? 'Transferring…' : 'Transfer'}
                            </Button>
                        </div>
                    </div>
                )}

                {isOwner && (
                    <div className="space-y-3 rounded-lg border border-destructive/30 p-4">
                        <div className="flex items-center gap-2">
                            <Trash2 className="h-4 w-4 text-destructive" aria-hidden="true" />
                            <p className="text-sm font-medium text-destructive">Delete organization</p>
                        </div>
                        <p className="text-xs text-muted-foreground">
                            Permanently deletes {org.name}, removes all memberships and shared notes, and releases @
                            {org.slug}. Type <strong>{org.slug}</strong> to confirm.
                        </p>
                        {groupLinked && (
                            <label className="flex items-start gap-2 text-xs text-muted-foreground">
                                <input
                                    type="checkbox"
                                    className="mt-0.5"
                                    checked={deleteGroupPrompts}
                                    onChange={(e) => setDeleteGroupPrompts(e.target.checked)}
                                />
                                <span>
                                    Also delete its prompts from the linked Atmosphere Group. Otherwise they stay
                                    public there. Replies are deleted either way.
                                </span>
                            </label>
                        )}
                        <div className="flex flex-col gap-2 sm:flex-row">
                            <Input
                                aria-label="Confirm organization handle"
                                value={deleteConfirmSlug}
                                onChange={(e) => setDeleteConfirmSlug(e.target.value)}
                                placeholder={org.slug}
                                className="flex-1"
                            />
                            <Button
                                type="button"
                                variant="destructive"
                                size="sm"
                                disabled={deleteConfirmSlug.trim().toLowerCase() !== org.slug.toLowerCase()}
                                isLoading={deleting}
                                onClick={() => void handleDeleteOrg()}
                            >
                                {deleting ? 'Deleting…' : 'Delete organization'}
                            </Button>
                        </div>
                    </div>
                )}
            </section>
        </div>
    );
}
