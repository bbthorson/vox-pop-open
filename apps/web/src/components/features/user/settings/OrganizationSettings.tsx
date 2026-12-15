'use client';

import React, { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { toast } from 'sonner';
import { Building2, Check, Mail, Plus, Settings, X } from 'lucide-react';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { Button } from '@vox-pop/ui/components/ui/button';
import { getSettingsSection, settingsItemsFor, type SettingsItemDescriptor } from 'shared/types/settings';
import { HelpText, SettingsGroup, SettingsRow } from './primitives';

interface OrgOption {
  id: string;
  name: string;
  slug: string;
  role: string;
  avatarUrl?: string;
}

interface PendingInvite {
  record: {
    id: string;
    orgId: string;
    role: 'admin' | 'member';
    targetDid: string;
    targetHandle?: string;
  };
  inviterName?: string;
  orgName: string;
}

/**
 * Organizations — at `/settings/organizations`.
 *
 * A person's settings show which orgs they belong to, any pending invitations
 * addressed to their AT Protocol DID, and links out to each org's own settings
 * (`/orgs/[slug]/settings`) or `/orgs/new` (`specs/organizations.md` § 11).
 */
export default function OrganizationSettings({ organizations }: { organizations: OrgOption[] }) {
  const items = settingsItemsFor(getSettingsSection('organizations'), 'web');

  return (
    <div className="space-y-6">
      <PendingInvitesSection />
      {items.map((item) => (
        <SettingsGroup key={item.id} title={item.label} description={item.blurb}>
          <OrganizationItem item={item} organizations={organizations} />
        </SettingsGroup>
      ))}
    </div>
  );
}

function PendingInvitesSection() {
  const auth = useAuthState();
  const api = useAuthenticatedApi();
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (auth.status !== 'signed-in') return;
    let cancelled = false;
    api
      .getData<PendingInvite[]>('/organizations/invites/mine')
      .then((list) => {
        if (!cancelled) setInvites(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, auth.status]);

  if (invites.length === 0) return null;

  const handleAccept = async (inv: PendingInvite) => {
    setBusyId(inv.record.id);
    try {
      await api.postData(`/organizations/${encodeURIComponent(inv.record.orgId)}/invites/${encodeURIComponent(inv.record.id)}`);
      setInvites((prev) => prev.filter((i) => i.record.id !== inv.record.id));
      toast.success(`Joined ${inv.orgName}`);
      window.location.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not accept invitation');
    } finally {
      setBusyId(null);
    }
  };

  const handleDecline = async (inv: PendingInvite) => {
    setBusyId(inv.record.id);
    try {
      await api.deleteData(`/organizations/${encodeURIComponent(inv.record.orgId)}/invites/${encodeURIComponent(inv.record.id)}`);
      setInvites((prev) => prev.filter((i) => i.record.id !== inv.record.id));
      toast.success(`Declined invitation to ${inv.orgName}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not decline invitation');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <SettingsGroup
      title="Pending invitations"
      description="Teams that invited your AT Protocol account."
    >
      <div className="space-y-3">
        {invites.map((inv) => {
          const isBusy = busyId === inv.record.id;
          return (
            <div key={inv.record.id} className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border bg-secondary">
                  <Mail className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">{inv.orgName}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    Role: {inv.record.role}
                    {inv.inviterName ? ` · invited by ${inv.inviterName}` : ''}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  disabled={isBusy}
                  onClick={() => void handleAccept(inv)}
                >
                  <Check className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                  Accept
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={isBusy}
                  aria-label={`Decline invitation to ${inv.orgName}`}
                  onClick={() => void handleDecline(inv)}
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </SettingsGroup>
  );
}

/**
 * Descriptor id → control, the same dispatch shape as `AccountItem`. The
 * `default` branch keeps a newly registered item visible as its own row instead
 * of vanishing because nobody added a case here.
 */
function OrganizationItem({ item, organizations }: { item: SettingsItemDescriptor; organizations: OrgOption[] }) {
  switch (item.id) {
    case 'memberships':
      return <MembershipList organizations={organizations} />;
    default:
      return (
        <SettingsRow
          label={item.label}
          blurb={item.blurb}
          right={<span className="text-xs text-muted-foreground">Not here yet</span>}
          muted
        />
      );
  }
}

/**
 * Renders an empty state rather than hiding: "you're in no orgs" is a fact
 * worth stating to someone who followed a link here.
 */
function MembershipList({ organizations }: { organizations: OrgOption[] }) {
  return (
    <div className="space-y-4">
      {organizations.length === 0 ? (
        <HelpText>You’re not a member of any organizations. When a team adds you, it shows up here.</HelpText>
      ) : (
        organizations.map((org) => (
          <div key={org.id} className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border bg-secondary">
              {org.avatarUrl ? (
                <Image src={org.avatarUrl} alt={org.name} width={36} height={36} className="rounded-full object-cover" />
              ) : (
                <Building2 className="h-4 w-4 text-muted-foreground" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground">{org.name}</p>
              <p className="text-xs text-muted-foreground">
                @{org.slug} &middot; {org.role}
              </p>
            </div>
            <Link
              href={`/orgs/${encodeURIComponent(org.slug)}/settings`}
              className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
            >
              <Settings className="h-3.5 w-3.5" aria-hidden="true" />
              Manage
            </Link>
          </div>
        ))
      )}
      <div className="pt-1">
        <Link
          href="/orgs/new"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          New organization
        </Link>
      </div>
    </div>
  );
}
