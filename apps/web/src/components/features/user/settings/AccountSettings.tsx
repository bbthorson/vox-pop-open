'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertTriangle, CheckCircle, Globe, Loader2, Phone, Send } from 'lucide-react';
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
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import type { ProfileView } from 'shared/types/views';
import {
  getSettingsSection,
  settingsItemsFor,
  type SettingsItemDescriptor,
} from 'shared/types/settings';
import { HelpText, SettingsGroup, SettingsRow } from './primitives';

/**
 * Account — at `/settings/account`.
 *
 * Sign-in is AT Protocol only, so this screen holds no email, no password and
 * no second factor: the user's PDS does authentication, and "security" left the
 * section's name with them. What is left is the Bluesky identity you sign in
 * with, the phone number that resolves to you when it calls in, and deletion.
 * API keys moved to Developers (`/settings/developers`) and memberships to
 * Organizations, so this stays an account screen rather than the place things
 * go by default.
 *
 * Deletion sits in its own danger block at the bottom rather than being a row
 * among the ordinary ones. Sign-out is not here at all — it's on the hub, one
 * tap from anywhere, which is where `apps/mobile` already had it.
 *
 * ## Driven by the descriptor registry
 *
 * Which items exist, what they're called, and what their blurb says all come
 * from `SETTINGS_SECTIONS` — the same source `apps/mobile`'s
 * `AccountSettingsScreen` reads.
 *
 * What web keeps for itself is the **grouping**: mobile pushes a sub-screen per
 * item, so one card per item is right there; here a standalone card per item
 * on one desktop page would read as a list of unrelated boxes. `GROUPS` below
 * assigns descriptor ids to cards, and anything registered but unassigned falls
 * through to the trailing group rather than being silently dropped.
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
  id?: string;
  itemIds: readonly string[];
}[] = [
  {
    title: 'Identity',
    description: 'Who you are to Vox Pop. Never shown publicly unless you choose to.',
    id: 'identity',
    itemIds: ['identity', 'phone-number'],
  },
];

export default function AccountSettings({ initialData }: { initialData: ProfileView }) {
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
            <AccountItem key={item.id} item={item} initialData={initialData} />
          ))}
        </SettingsGroup>
      ))}

      {unplaced.length > 0 && (
        <SettingsGroup title="More" description="Registered in settings but not yet placed on this screen.">
          {unplaced.map((item) => (
            <AccountItem key={item.id} item={item} initialData={initialData} />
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
function AccountItem({ item, initialData }: { item: SettingsItemDescriptor; initialData: ProfileView }) {
  switch (item.id) {
    case 'identity':
      return (
        <>
          <BlueskyIdentityRow item={item} initialData={initialData} />
          <AtmospherePostingRow initialData={initialData} />
        </>
      );
    case 'phone-number':
      return <PhoneNumberSection item={item} initialData={initialData} />;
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
          ? 'You sign in with this atproto account. It also shows on your public profile.'
          : item.blurb
      }
      right={
        blueskyHandle ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <CheckCircle className="h-3.5 w-3.5 shrink-0 text-success" />
            <span className="font-mono">@{blueskyHandle}</span>
          </span>
        ) : null
      }
    />
  );
}

/**
 * Opt-in posting connection (`specs/future/bluesky-posting.md` § 2.1).
 * Sign-in keeps only the `atproto` scope; this row grants and revokes the
 * narrow posting permission separately.
 */
function AtmospherePostingRow({ initialData }: { initialData: ProfileView }) {
  const authenticatedApi = useAuthenticatedApi();
  const searchParams = useSearchParams();
  const [connected, setConnected] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  const hasDid = Boolean(initialData.bluesky?.did);

  useEffect(() => {
    const outcome = searchParams.get('atmosphere_posting');
    if (outcome === 'connected') toast.success('Atmosphere posting connected.');
    else if (outcome === 'denied') toast.info('Posting connection cancelled.');
    else if (outcome === 'unsupported') toast.error('Your PDS did not grant posting permissions.');
    else if (outcome === 'account_mismatch') toast.error('Signed in with a different account than your Vox Pop login.');
    else if (outcome === 'error') toast.error('Could not connect Atmosphere posting.');
  }, [searchParams]);

  useEffect(() => {
    if (!hasDid) return;
    let live = true;
    authenticatedApi
      .getData<{ connected: boolean }>('/atproto/posting/status')
      .then((data) => {
        if (live) setConnected(Boolean(data?.connected));
      })
      .catch(() => {
        if (live) setConnected(false);
      });
    return () => {
      live = false;
    };
  }, [authenticatedApi, hasDid]);

  const handleConnect = useCallback(async () => {
    setBusy(true);
    try {
      const data = await authenticatedApi.post<{ url: string }>('/atproto/posting/connect', {
        returnTo: '/settings/account',
      });
      if (data?.url) {
        window.location.assign(data.url);
        return;
      }
      toast.error('Could not start posting connection.');
    } catch {
      toast.error('Could not start posting connection.');
    } finally {
      setBusy(false);
    }
  }, [authenticatedApi]);

  const handleDisconnect = useCallback(async () => {
    setBusy(true);
    try {
      await authenticatedApi.post('/atproto/posting/disconnect', {});
      setConnected(false);
      toast.success('Atmosphere posting disconnected.');
    } catch {
      toast.error('Could not disconnect Atmosphere posting.');
    } finally {
      setBusy(false);
    }
  }, [authenticatedApi]);

  return (
    <SettingsRow
      icon={Send}
      label="Atmosphere posting"
      blurb="Allow Vox Pop to publish prompt videos you choose from the share dialog."
      right={
        !hasDid ? (
          <span className="text-xs text-muted-foreground">Requires AT Protocol sign-in</span>
        ) : connected === null ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : connected ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleDisconnect}
            disabled={busy}
            data-testid="atmosphere-posting-disconnect"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
            Disconnect
          </Button>
        ) : (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleConnect}
            disabled={busy}
            data-testid="atmosphere-posting-connect"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
            Connect
          </Button>
        )
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Phone number
// ---------------------------------------------------------------------------

/**
 * The account's phone number — an identity, not an authentication step.
 *
 * Nothing asks for it at sign-in (that is AT Protocol, and only that). What it
 * does is resolve to this account: a voicemail left from it, or a reply page
 * verified with it, lands as this user rather than minting a stranger
 * (`findOrCreateAuthUserByPhone`). It is also not the call-forwarding number —
 * that wizard on `/settings/calls` asks for its own.
 *
 * `DELETE /users/me/phone` is the inverse of linking, and it refuses (409) if
 * the number is the account's only credential.
 */
function PhoneNumberSection({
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
      // BFF's Twilio Verify endpoints — they attach the number to the current user without disturbing the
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
          blurb={`${item.blurb} Never shown publicly.`}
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
        {linkError && (
          <p role="alert" className="text-xs text-destructive">
            {linkError}
          </p>
        )}
      </div>
    );
  }

  if (linkStep === 'linked') {
    return (
      <div role="status" className="flex items-center gap-3 rounded-lg border border-success/20 bg-success/5 p-3">
        <CheckCircle className="h-5 w-5 shrink-0 text-success" aria-hidden="true" />
        <p className="text-sm text-success">
          Phone number linked. Calls and replies from it will count as you.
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

      {linkError && (
        <div role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          {linkError}
        </div>
      )}

      {linkStep === 'phone' && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!linkLoading) void handleSendLinkOtp();
          }}
        >
          <label htmlFor="settings-link-phone" className="sr-only">
            US phone number
          </label>
          <div className="flex gap-2">
            <div className="flex h-9 items-center rounded-md border border-input bg-muted px-3 text-sm" aria-hidden="true">
              +1
            </div>
            <Input
              id="settings-link-phone"
              type="tel"
              autoComplete="tel-national"
              placeholder="(555) 123-4567"
              value={linkPhone}
              onChange={(e) => setLinkPhone(e.target.value)}
              maxLength={14}
              className="h-9"
              aria-invalid={!!linkError || undefined}
              autoFocus
            />
          </div>
          <div className="flex gap-2">
            <Button type="submit" size="sm" isLoading={linkLoading}>
              Send code
            </Button>
            <Button
              type="button"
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
        </form>
      )}

      {linkStep === 'otp' && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!linkLoading && linkOtp.length === 6) void handleVerifyAndLinkPhone();
          }}
        >
          <label htmlFor="settings-link-otp" className="sr-only">
            6-digit verification code
          </label>
          <Input
            id="settings-link-otp"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="123456"
            value={linkOtp}
            onChange={(e) => setLinkOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
            maxLength={6}
            className="h-9 max-w-[200px]"
            aria-invalid={!!linkError || undefined}
            autoFocus
          />
          <div className="flex gap-2">
            <Button type="submit" size="sm" isLoading={linkLoading} disabled={linkOtp.length !== 6}>
              Link phone
            </Button>
            <Button
              type="button"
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
        </form>
      )}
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
          blurb="Deactivates your account: your prompts are archived and stop taking replies, calls to your numbers stop, and you can't sign in again. Nothing is erased."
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
                    This deactivates your account and releases your handle. Every prompt is archived, so it disappears
                    from your public pages and stops taking replies. Calls to your numbers stop reaching you, and you
                    won&apos;t be able to sign in again. Your recordings aren&apos;t erased; email{' '}
                    {APP_CONFIG.SUPPORT_EMAIL} to have the account restored or erased.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter className="mt-4 gap-2 sm:justify-center">
                  <Button variant="outline" onClick={() => setDeleteDialogOpen(false)} disabled={deleteLoading}>
                    Cancel
                  </Button>
                  <Button variant="destructive" onClick={handleDeleteAccount} isLoading={deleteLoading}>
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
