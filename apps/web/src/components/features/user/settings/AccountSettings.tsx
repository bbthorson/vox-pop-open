'use client';

import React, { useCallback, useState } from 'react';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { AlertTriangle, Building2, CheckCircle, Globe, Loader2, Phone } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthAdapter, useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { describeAuthError } from '@vox-pop/web-auth/lib/auth/auth-error-messages';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@vox-pop/ui/components/ui/dialog';
import { EnableNotificationsButton } from '@/components/notifications/NotificationManager';
import type { ProfileView } from 'shared/types/views';
import {
  getSettingsSection,
  isValidContactEmail,
  settingsItemsFor,
  type SettingsItemDescriptor,
} from 'shared/types/settings';
import { Field, HelpText, SettingsGroup, SettingsRow } from './primitives';

export interface OrgOption {
  id: string;
  name: string;
  slug: string;
  role: string;
  avatarUrl?: string;
}

/**
 * Account & security — at `/settings/account`.
 *
 * Phone appears here exactly once, as **2FA**. Call routing (phone as an
 * inbound channel) is a different concept on a different screen; the old
 * single-page layout put both within one scroll and had to spend a paragraph
 * per group insisting they weren't the same thing.
 *
 * Deletion sits in its own danger block at the bottom rather than being a row
 * among the ordinary ones. Sign-out is not here at all — it's on the hub, one
 * tap from anywhere, which is where `apps/mobile` already had it.
 *
 * ## Driven by the descriptor registry
 *
 * Which items exist, what they're called, and what their blurb says all come
 * from `SETTINGS_SECTIONS` — the same source `apps/mobile`'s
 * `AccountSettingsScreen` reads. This screen previously re-typed all of it by
 * hand, and two had already drifted (`notifications` was rendered as "Push
 * notifications", `identity`'s blurb had been rewritten), which is exactly the
 * failure mode the registry was introduced to prevent.
 *
 * What web keeps for itself is the **grouping**: mobile pushes a sub-screen per
 * item, so one card per item is right there; here six standalone cards on one
 * desktop page would read as a list of unrelated boxes. `GROUPS` below assigns
 * descriptor ids to cards, and anything registered but unassigned falls through
 * to the trailing group rather than being silently dropped.
 */

/** Descriptor ids rendered inside the danger block instead of a normal group. */
const DANGER_ITEM_IDS = ['delete-account'];

/**
 * Web's card layout over the registry's flat item list. Ids are descriptor ids;
 * the title/blurb of each *item* still comes from the descriptor, so only the
 * grouping lives here.
 */
const GROUPS: readonly {
  title: string;
  description: string;
  /** Anchor target, so `ChannelsOverview`'s "Configure ›" links still land. */
  id?: string;
  itemIds: readonly string[];
}[] = [
  {
    title: 'Contact',
    description: 'How Vox Pop reaches you. Never shown publicly.',
    itemIds: ['email', 'notifications'],
  },
  {
    title: 'Sign-in & security',
    description: 'The identity you sign in with, plus an optional second factor.',
    id: 'channel-bluesky',
    itemIds: ['identity', 'two-factor'],
  },
  {
    title: 'Organizations',
    description: 'Teams and communities you belong to. Membership shows on team pages, not your personal profile.',
    itemIds: ['organizations'],
  },
];

export default function AccountSettings({
  initialData,
  organizations = [],
}: {
  initialData: ProfileView;
  organizations?: OrgOption[];
}) {
  const section = getSettingsSection('account');
  const items = settingsItemsFor(section, 'web');
  const byId = new Map(items.map((i) => [i.id, i]));

  const grouped = GROUPS.map((group) => ({
    ...group,
    items: group.itemIds.map((id) => byId.get(id)).filter((i): i is SettingsItemDescriptor => !!i),
  })).filter((group) => group.items.length > 0);

  // Registered, surfaced on web, and not placed by `GROUPS` or the danger
  // block. Rendering these rather than dropping them is what makes adding a
  // descriptor safe: a new item shows up as its own honest row instead of
  // existing only in `packages/shared`.
  const placed = new Set([...GROUPS.flatMap((g) => g.itemIds), ...DANGER_ITEM_IDS]);
  const unplaced = items.filter((i) => !placed.has(i.id));

  const deleteItem = byId.get('delete-account');

  return (
    <div className="space-y-6">
      {grouped.map((group) => (
        <SettingsGroup key={group.title} id={group.id} title={group.title} description={group.description}>
          {group.items.map((item) => (
            <AccountItem
              key={item.id}
              item={item}
              initialData={initialData}
              organizations={organizations}
            />
          ))}
        </SettingsGroup>
      ))}

      {unplaced.length > 0 && (
        <SettingsGroup title="More" description="Registered in settings but not yet placed on this screen.">
          {unplaced.map((item) => (
            <AccountItem
              key={item.id}
              item={item}
              initialData={initialData}
              organizations={organizations}
            />
          ))}
        </SettingsGroup>
      )}

      {deleteItem && <DangerZone item={deleteItem} />}
    </div>
  );
}

/**
 * Descriptor id → the control that serves it. Mirrors the same dispatch in
 * `apps/mobile/src/components/settings/AccountSettingsScreen.tsx`.
 *
 * `SettingsItemDescriptor.id` is a `string`, not a union, so this cannot be
 * exhaustive by type. The `default` branch is the compensation: a newly
 * registered item renders as its own label and blurb with an honest marker,
 * rather than vanishing because nobody remembered this file.
 */
function AccountItem({
  item,
  initialData,
  organizations,
}: {
  item: SettingsItemDescriptor;
  initialData: ProfileView;
  organizations: OrgOption[];
}) {
  switch (item.id) {
    case 'email':
      return <EmailField item={item} initialData={initialData} />;
    case 'notifications':
      return <SettingsRow label={item.label} blurb={item.blurb} right={<EnableNotificationsButton />} />;
    case 'identity':
      return <BlueskyIdentityRow item={item} initialData={initialData} />;
    case 'two-factor':
      return <TwoFactorSection item={item} initialData={initialData} />;
    case 'organizations':
      return <OrganizationsList organizations={organizations} />;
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

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

/**
 * Saves on blur, like it always did, but with two fixes.
 *
 * It **validates before spending the request** — previously a typo travelled to
 * the BFF and came back as a generic 400 toast, which reads as a broken save
 * rather than a bad address. And it **can be cleared**: the old handler bailed
 * on an empty value (`if (!value …) return`), so an address could be changed but
 * never removed. The route now normalizes `''` to null for exactly this.
 */
function EmailField({ item, initialData }: { item: SettingsItemDescriptor; initialData: ProfileView }) {
  const authenticatedApi = useAuthenticatedApi();
  const [saved, setSaved] = useState(initialData.email || '');
  const [error, setError] = useState<string | null>(null);

  const onBlur = useCallback(
    async (value: string) => {
      const next = value.trim();
      if (next === saved) return;

      if (next !== '' && !isValidContactEmail(next)) {
        setError('That doesn’t look like an email address.');
        return;
      }
      setError(null);

      try {
        await authenticatedApi.patchData('/users/me', { email: next });
        setSaved(next);
        toast.success(next === '' ? 'Email removed.' : 'Email saved.');
      } catch (err) {
        setError((err as Error).message || 'Failed to save email.');
      }
    },
    [authenticatedApi, saved],
  );

  return (
    <Field label={item.label} help={item.blurb} error={error ?? undefined}>
      <Input
        defaultValue={initialData.email || ''}
        onBlur={(e) => void onBlur(e.target.value)}
        type="email"
        placeholder="you@example.com"
        data-testid="settings-email-input"
        className="bg-background"
      />
    </Field>
  );
}

// ---------------------------------------------------------------------------
// Bluesky identity
// ---------------------------------------------------------------------------

/**
 * Bluesky is the login (PR #642), so this is a read-only fact rather than a
 * linkable connection. The "show publicly" toggle lives on the profile screen,
 * where every published field lives.
 */
function BlueskyIdentityRow({
  item,
  initialData,
}: {
  item: SettingsItemDescriptor;
  initialData: ProfileView;
}) {
  const blueskyHandle = initialData.bluesky?.handle;

  return (
    <SettingsRow
      icon={Globe}
      label={item.label}
      blurb={
        blueskyHandle
          ? 'You sign in with Bluesky. Toggle “Show my Bluesky” on your profile to surface it publicly.'
          : item.blurb
      }
      right={
        blueskyHandle ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <CheckCircle className="h-3.5 w-3.5 flex-shrink-0 text-success" />
            <span className="font-mono">@{blueskyHandle}</span>
          </span>
        ) : null
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Two-factor (phone)
// ---------------------------------------------------------------------------

/**
 * Phone as a SECOND FACTOR — not a login method, and not the inbound call
 * channel (that's /settings/calls).
 *
 * The unlink half is new. Linking was possible from day one and unlinking was
 * not, so a mistyped-but-verified number was permanent; `DELETE /users/me/phone`
 * is the missing inverse, and it refuses (409) if the number is the account's
 * only credential.
 */
function TwoFactorSection({
  item,
  initialData,
}: {
  item: SettingsItemDescriptor;
  initialData: ProfileView;
}) {
  const authAdapter = useAuthAdapter();
  const authState = useAuthState();
  const authUser = authState.status === 'signed-in' ? authState.user : null;
  const authenticatedApi = useAuthenticatedApi();
  const router = useRouter();

  const [unlinked, setUnlinked] = useState(false);
  const linkedNumber = unlinked ? null : authUser?.phoneNumber || initialData.phoneNumber || null;

  const [linkPhone, setLinkPhone] = useState('');
  const [linkOtp, setLinkOtp] = useState('');
  const [linkStep, setLinkStep] = useState<'idle' | 'phone' | 'otp' | 'linked'>('idle');
  const [linkLoading, setLinkLoading] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkVerificationId, setLinkVerificationId] = useState<string | null>(null);
  const [unlinking, setUnlinking] = useState(false);

  const handleSendLinkOtp = useCallback(async () => {
    const digits = linkPhone.replace(/\D/g, '');
    if (digits.length !== 10) {
      setLinkError('Please enter a 10-digit US phone number.');
      return;
    }
    setLinkLoading(true);
    setLinkError(null);
    try {
      // No reCAPTCHA step. `linkPhone`/`confirmLinkPhone` are HTTP calls to the
      // BFF's Twilio Verify endpoints now, not Firebase credential linking —
      // they attach the number to the current user without disturbing the
      // session, and the abuse gating (per-IP and per-number rate limits) is
      // enforced server-side.
      const result = await authAdapter.linkPhone({ phoneNumber: `+1${digits}` });
      if (!result.ok) {
        setLinkError(describeAuthError(result.error).message);
        return;
      }
      setLinkVerificationId(result.value.confirmationId);
      setLinkStep('otp');
    } finally {
      setLinkLoading(false);
    }
  }, [authAdapter, linkPhone]);

  const handleVerifyAndLinkPhone = useCallback(async () => {
    if (!authUser || !linkVerificationId) return;
    if (linkOtp.length !== 6) {
      setLinkError('Please enter the 6-digit code.');
      return;
    }
    setLinkLoading(true);
    setLinkError(null);
    try {
      const result = await authAdapter.confirmLinkPhone({
        confirmationId: linkVerificationId,
        code: linkOtp,
      });
      if (!result.ok) {
        setLinkError(describeAuthError(result.error).message);
        if (result.error.code === 'invalid-credential' && result.error.which === 'code') setLinkOtp('');
        return;
      }
      setLinkStep('linked');
      setUnlinked(false);
      toast.success('Phone number linked.');
      router.refresh();
    } finally {
      setLinkLoading(false);
    }
  }, [authAdapter, authUser, linkVerificationId, linkOtp, router]);

  const handleUnlink = useCallback(async () => {
    setUnlinking(true);
    setLinkError(null);
    try {
      await authenticatedApi.deleteData('/users/me/phone');
      // Local state leads rather than waiting on the refresh: `authUser`
      // carries its own copy of the number from the session, so a refresh
      // alone would leave the row showing a number that is no longer on file.
      setUnlinked(true);
      setLinkStep('idle');
      toast.success('Phone number removed.');
      router.refresh();
    } catch (err) {
      // The server's 409 names the reason (it's the only credential); prefer it.
      setLinkError((err as Error).message || 'Could not remove that number.');
    } finally {
      setUnlinking(false);
    }
  }, [authenticatedApi, router]);

  if (linkedNumber) {
    return (
      <div className="space-y-3 border-t border-border pt-4">
        <SettingsRow
          icon={Phone}
          label={item.label}
          blurb="Used when you sign in. Never shown publicly."
          right={
            <div className="flex items-center gap-3">
              <span className="font-mono text-xs text-muted-foreground">{linkedNumber}</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void handleUnlink()}
                disabled={unlinking}
                data-testid="settings-unlink-phone-button"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                {unlinking ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
                Remove
              </Button>
            </div>
          }
        />
        {linkError && <p className="text-xs text-destructive">{linkError}</p>}
      </div>
    );
  }

  if (linkStep === 'linked') {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-success/20 bg-success/5 p-3">
        <CheckCircle className="h-5 w-5 flex-shrink-0 text-success" />
        <p className="text-sm text-success">
          Phone number linked. It&apos;ll be used as a second factor when you sign in.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3 border-t border-border pt-4">
      <SettingsRow
        icon={Phone}
        label={item.label}
        blurb={item.blurb}
        right={
          linkStep === 'idle' ? (
            <Button variant="outline" size="sm" onClick={() => setLinkStep('phone')}>
              Add phone
            </Button>
          ) : null
        }
      />

      {linkError && <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{linkError}</div>}

      {linkStep === 'phone' && (
        <div className="space-y-3">
          <div className="flex gap-2">
            <div className="flex h-9 items-center rounded-md border bg-muted px-3 text-sm">+1</div>
            <Input
              type="tel"
              placeholder="(555) 123-4567"
              value={linkPhone}
              onChange={(e) => setLinkPhone(e.target.value)}
              maxLength={14}
              className="h-9"
              autoFocus
            />
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={handleSendLinkOtp} disabled={linkLoading}>
              {linkLoading ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
              Send code
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setLinkStep('idle');
                setLinkError(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {linkStep === 'otp' && (
        <div className="space-y-3">
          <Input
            type="text"
            inputMode="numeric"
            placeholder="123456"
            value={linkOtp}
            onChange={(e) => setLinkOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
            maxLength={6}
            className="h-9 max-w-[200px]"
            autoFocus
          />
          <div className="flex gap-2">
            <Button size="sm" onClick={handleVerifyAndLinkPhone} disabled={linkLoading || linkOtp.length !== 6}>
              {linkLoading ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
              Link phone
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setLinkStep('phone');
                setLinkOtp('');
                setLinkError(null);
              }}
            >
              Different number
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Organizations
// ---------------------------------------------------------------------------

/**
 * Renders an empty state rather than hiding, which is what the hand-written
 * version did. A registered item that renders nothing at all is indistinguishable
 * from one that got dropped — and "you're in no orgs" is a fact worth stating on
 * a screen whose hub row counts them.
 */
function OrganizationsList({ organizations }: { organizations: OrgOption[] }) {
  // No `item.label` here: the enclosing group is already headed
  // "Organizations", so a row repeating it is the word twice in a row.
  if (organizations.length === 0) {
    return <HelpText>You’re not a member of any organizations yet.</HelpText>;
  }

  return (
    <div className="space-y-4">
      {organizations.map((org) => (
        <div key={org.id} className="flex items-center gap-3">
          <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full border border-border bg-secondary">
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
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Danger zone
// ---------------------------------------------------------------------------

/**
 * Separated by a destructive border rather than buried as the last row of a
 * general group, so it reads as a different kind of action before it's read at
 * all.
 */
function DangerZone({ item }: { item: SettingsItemDescriptor }) {
  const authAdapter = useAuthAdapter();
  const authenticatedApi = useAuthenticatedApi();
  const router = useRouter();
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const handleDeleteAccount = useCallback(async () => {
    setDeleteLoading(true);
    try {
      await authenticatedApi.postData('/users/me/delete', { confirm: true });
      toast.success('Account deactivated.');
      await authAdapter.signOut();
      router.push('/');
    } catch (err) {
      console.error('Delete account error:', err);
      toast.error(err instanceof Error ? err.message : 'Failed to delete account');
    } finally {
      setDeleteLoading(false);
      setDeleteDialogOpen(false);
    }
  }, [authAdapter, router, authenticatedApi]);

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-destructive">Danger zone</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">This can&apos;t easily be undone.</p>
      </div>
      <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-5">
        <SettingsRow
          label={item.label}
          blurb="Deactivates your account and releases your handle. Your prompts and replies stay visible, unlinked from a profile."
          right={
            <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
              <DialogTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  data-testid="settings-delete-account-button"
                  className="border-destructive/30 text-destructive hover:bg-destructive/10"
                >
                  Delete
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10">
                    <AlertTriangle className="h-6 w-6 text-destructive" />
                  </div>
                  <DialogTitle className="text-center">Delete your account?</DialogTitle>
                  <DialogDescription className="text-center">
                    This will deactivate your account and release your handle. Your prompts and replies will remain
                    visible but will no longer be linked to an active profile. This action cannot be easily undone.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter className="mt-4 gap-2 sm:justify-center">
                  <Button variant="outline" onClick={() => setDeleteDialogOpen(false)} disabled={deleteLoading}>
                    Cancel
                  </Button>
                  <Button variant="destructive" onClick={handleDeleteAccount} disabled={deleteLoading}>
                    {deleteLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                    I understand, delete my account
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          }
        />
        <HelpText>Signing out instead? That&apos;s on the settings home screen.</HelpText>
      </div>
    </section>
  );
}
