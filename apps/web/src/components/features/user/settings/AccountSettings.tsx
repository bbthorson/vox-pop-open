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
 */
export default function AccountSettings({
  initialData,
  organizations = [],
}: {
  initialData: ProfileView;
  organizations?: OrgOption[];
}) {
  const authAdapter = useAuthAdapter();
  const authState = useAuthState();
  const authUser = authState.status === 'signed-in' ? authState.user : null;
  const authenticatedApi = useAuthenticatedApi();
  const router = useRouter();

  const blueskyHandle = initialData.bluesky?.handle;
  const phoneNumber = authUser?.phoneNumber || initialData.phoneNumber;
  const hasPhone = !!phoneNumber;

  // ── Phone linking (second factor) ──────────────────────────────────────
  const [linkPhone, setLinkPhone] = useState('');
  const [linkOtp, setLinkOtp] = useState('');
  const [linkStep, setLinkStep] = useState<'idle' | 'phone' | 'otp' | 'linked'>('idle');
  const [linkLoading, setLinkLoading] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkVerificationId, setLinkVerificationId] = useState<string | null>(null);

  const handleSendLinkOtp = useCallback(async () => {
    const digits = linkPhone.replace(/\D/g, '');
    if (digits.length !== 10) {
      setLinkError('Please enter a 10-digit US phone number.');
      return;
    }
    setLinkLoading(true);
    setLinkError(null);
    try {
      // The adapter owns reCAPTCHA (lazy init + caching) — no manual
      // RecaptchaVerifier construction here. `linkPhone`/`confirmLinkPhone`
      // bind the credential to the current user without disturbing the session.
      const verifierResult = await authAdapter.getRecaptchaVerifier();
      if (!verifierResult.ok) {
        setLinkError(describeAuthError(verifierResult.error).message);
        return;
      }
      const result = await authAdapter.linkPhone({
        phoneNumber: `+1${digits}`,
        verifier: verifierResult.value,
      });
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
      toast.success('Phone number linked!');
      router.refresh();
    } finally {
      setLinkLoading(false);
    }
  }, [authAdapter, authUser, linkVerificationId, linkOtp, router]);

  // ── Account deletion ───────────────────────────────────────────────────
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
    <div className="space-y-6">
      <SettingsGroup title="Contact" description="How Vox Pop reaches you. Never shown publicly.">
        <Field label="Email" help="Private. Used for account recovery and org invites only.">
          <Input
            defaultValue={initialData.email || ''}
            onBlur={async (e) => {
              const value = e.target.value;
              if (!value || value === initialData.email) return;
              try {
                await authenticatedApi.patchData('/users/me', { email: value });
                toast.success('Email saved.');
              } catch (err) {
                toast.error((err as Error).message || 'Failed to save email.');
              }
            }}
            type="email"
            placeholder="you@example.com"
            data-testid="settings-email-input"
            className="bg-background"
          />
        </Field>

        <SettingsRow
          label="Push notifications"
          blurb="Browser alerts when someone replies to one of your prompts."
          right={<EnableNotificationsButton />}
        />
      </SettingsGroup>

      <SettingsGroup
        id="channel-bluesky"
        title="Sign-in & security"
        description="The identity you sign in with, plus an optional second factor."
      >
        {/* Bluesky is the login (PR #642), so this is a read-only fact rather
            than a linkable connection. The "show publicly" toggle lives on the
            profile screen, where every published field lives. */}
        <SettingsRow
          icon={Globe}
          label="Bluesky identity"
          blurb={
            blueskyHandle
              ? 'You sign in with Bluesky. Toggle “Show my Bluesky” on your profile to surface it publicly.'
              : 'Your Bluesky sign-in identity appears here.'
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

        {/* Phone as a SECOND FACTOR — not a login method, and not the inbound
            call channel (that's /settings/calls). */}
        {hasPhone ? (
          <div className="border-t border-border pt-4">
            <SettingsRow
              icon={Phone}
              label="Two-factor authentication"
              blurb="Used when you sign in. Never shown publicly."
              right={<span className="font-mono text-xs text-muted-foreground">{phoneNumber}</span>}
            />
          </div>
        ) : linkStep === 'linked' ? (
          <div className="flex items-center gap-3 rounded-lg border border-success/20 bg-success/5 p-3">
            <CheckCircle className="h-5 w-5 flex-shrink-0 text-success" />
            <p className="text-sm text-success">
              Phone number linked. It&apos;ll be used as a second factor when you sign in.
            </p>
          </div>
        ) : (
          <div className="space-y-3 border-t border-border pt-4">
            <SettingsRow
              icon={Phone}
              label="Two-factor authentication"
              blurb="Add a phone number as a second factor when you sign in."
              right={
                linkStep === 'idle' ? (
                  <Button variant="outline" size="sm" onClick={() => setLinkStep('phone')}>
                    Add phone
                  </Button>
                ) : null
              }
            />

            {linkError && (
              <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{linkError}</div>
            )}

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
        )}
      </SettingsGroup>

      {organizations.length > 0 && (
        <SettingsGroup
          title="Organizations"
          description="Teams and communities you belong to. Membership shows on team pages, not your personal profile."
        >
          {organizations.map((org) => (
            <div key={org.id} className="flex items-center gap-3">
              <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full border border-border bg-secondary">
                {org.avatarUrl ? (
                  <Image
                    src={org.avatarUrl}
                    alt={org.name}
                    width={36}
                    height={36}
                    className="rounded-full object-cover"
                  />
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
        </SettingsGroup>
      )}

      {/* Danger zone — separated by a destructive border rather than buried as
          the last row of a general group, so it reads as a different kind of
          action before it's read at all. */}
      <section className="space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-destructive">Danger zone</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">This can&apos;t easily be undone.</p>
        </div>
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-5">
          <SettingsRow
            label="Delete account"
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
    </div>
  );
}
