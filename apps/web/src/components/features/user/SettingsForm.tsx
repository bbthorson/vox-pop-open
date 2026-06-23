'use client';

import React, { useState, useRef, useCallback, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuthAdapter, useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { describeAuthError } from '@vox-pop/web-auth/lib/auth/auth-error-messages';
import type { ProfileView } from 'shared/types/views';
import { storage } from '@vox-pop/web-auth/lib/firebase/client';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Textarea } from '@vox-pop/ui/components/ui/textarea';
import { Separator } from '@vox-pop/ui/components/ui/separator';
import { LogOut, User, Camera, Loader2, AlertCircle, Phone, CheckCircle, ChevronDown, ChevronUp, Globe, Trash2, AlertTriangle, Building2, Link as LinkIcon, X } from 'lucide-react';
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
import { toast } from 'sonner';
import Image from 'next/image';
import { useForm, useFieldArray } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { api } from '@vox-pop/web-api/client';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import CallForwardingSetup from './CallForwardingSetup';
import ChannelsOverview from './ChannelsOverview';
import { ProfilePreview } from './ProfilePreview';

// Only fields that appear on the public profile live in this schema — the
// "Save public profile" button writes exactly these. Operational fields like
// `email` are handled by their own (auto-save) inputs in the "How you reach
// Vox Pop" group so they can't piggyback on stale `defaultValues` here.
const ProfileSchema = z.object({
  handle: z.string()
    .min(3, 'Handle must be at least 3 characters')
    .regex(/^[a-z0-9_]+$/, 'Only lowercase letters, numbers, and underscores'),
  displayName: z.string().max(50, 'Display name must be under 50 characters').optional().default(''),
  bio: z.string().max(500, 'Bio must be under 500 characters').optional().default(''),
  website: z.union([z.string().url('Enter a valid URL (https://…)'), z.literal('')]).optional().default(''),
  links: z.array(z.object({
    label: z.string().min(1, 'Label required').max(40, 'Label too long'),
    url: z.string().url('Enter a valid URL'),
  })).max(5, 'Up to 5 links').default([]),
  showBlueskyPublicly: z.boolean().optional().default(false),
});

type ProfileFormData = z.infer<typeof ProfileSchema>;

function SettingsGroup({ title, description, children }: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {description && <p className="text-xs text-muted-foreground mt-0.5">{description}</p>}
      </div>
      <div className="rounded-xl border border-border bg-card/50 p-5 space-y-4">
        {children}
      </div>
    </div>
  );
}

function HelpText({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-muted-foreground mt-1">{children}</p>;
}

export interface OrgOption {
  id: string;
  name: string;
  slug: string;
  role: string;
  avatarUrl?: string;
}

export default function SettingsForm({ initialData, organizations = [] }: { initialData: ProfileView; organizations?: OrgOption[] }) {
  const authAdapter = useAuthAdapter();
  const authState = useAuthState();
  const authUser = authState.status === 'signed-in' ? authState.user : null;
  const authenticatedApi = useAuthenticatedApi();
  const router = useRouter();
  const searchParams = useSearchParams();

  // AT Protocol connection state
  const [atprotoHandle, setAtprotoHandle] = useState('');
  const [atprotoLoading, setAtprotoLoading] = useState(false);
  const [atprotoConnected, setAtprotoConnected] = useState(!!initialData.bluesky?.handle);

  useEffect(() => {
    const atprotoStatus = searchParams.get('atproto');
    if (atprotoStatus === 'connected') {
      toast.success('AT Protocol identity linked!');
      setAtprotoConnected(true);
      router.replace('/settings', { scroll: false });
    } else if (atprotoStatus === 'error') {
      const reason = searchParams.get('reason') || 'Unknown error';
      toast.error(`Failed to connect: ${reason}`);
      router.replace('/settings', { scroll: false });
    }
  }, [searchParams, router]);

  const defaultHandle = initialData.handle || '';

  const {
    register,
    handleSubmit,
    watch,
    formState: { isSubmitting, errors },
    setValue,
    control,
  } = useForm<ProfileFormData>({
    resolver: zodResolver(ProfileSchema),
    defaultValues: {
      handle: defaultHandle,
      displayName: initialData.displayName || '',
      bio: initialData.bio || '',
      website: initialData.website || '',
      links: initialData.links || [],
      showBlueskyPublicly: initialData.showBlueskyPublicly ?? false,
    },
  });

  const { fields: linkFields, append: appendLink, remove: removeLink } = useFieldArray({
    control,
    name: 'links',
  });

  // Watch every field so the preview re-renders per-keystroke.
  const watched = watch();

  // Debounced handle availability check
  const [handleStatus, setHandleStatus] = useState<'idle' | 'checking' | 'available' | 'taken'>('idle');
  const handleCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handle = watched.handle;

  useEffect(() => {
    if (handleCheckTimerRef.current) clearTimeout(handleCheckTimerRef.current);

    if (!handle || handle.length < 3 || handle === initialData.handle) {
      setHandleStatus('idle');
      return;
    }

    setHandleStatus('checking');
    handleCheckTimerRef.current = setTimeout(async () => {
      try {
        const data = await authenticatedApi.getData<{ available: boolean }>(`/users/me/handle/available?candidate=${encodeURIComponent(handle)}`);
        setHandleStatus(data.available ? 'available' : 'taken');
      } catch {
        setHandleStatus('idle');
      }
    }, 500);

    return () => {
      if (handleCheckTimerRef.current) clearTimeout(handleCheckTimerRef.current);
    };
  }, [handle, initialData.handle, authenticatedApi]);

  // Avatar state
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleLogout = async () => {
    try {
      const r = await authAdapter.signOut();
      if (!r.ok) {
        toast.error('Logout failed. Please try again.');
        return;
      }
      router.push('/');
    } catch (err) {
      console.error('Logout failed:', err);
      toast.error('Logout failed. Please try again.');
    }
  };

  const handleAtprotoConnect = useCallback(async () => {
    if (!atprotoHandle.trim()) {
      toast.error('Please enter your Bluesky handle.');
      return;
    }
    setAtprotoLoading(true);
    try {
      const data = await api.postData<{ url: string }>('/atproto/authorize', { handle: atprotoHandle.trim() });
      window.location.href = data.url;
    } catch (err) {
      console.error('AT Proto authorize error:', err);
      toast.error(err instanceof Error ? err.message : 'Failed to start authorization');
      setAtprotoLoading(false);
    }
  }, [atprotoHandle]);

  const handleAtprotoDisconnect = useCallback(async () => {
    setAtprotoLoading(true);
    try {
      // PR-F3b stage 2 ported `/atproto/disconnect` to core-api; the
      // call is now cross-origin and needs a bearer. Other atproto
      // routes (authorize/callback/client-metadata.json) stay on
      // apps/web because the OAuth callback URL is PDS-registered to
      // this origin — they keep using `api` via the SAME_ORIGIN_PATHS
      // carve-out in `lib/api/client.ts`.
      await authenticatedApi.postData('/atproto/disconnect', undefined);
      setAtprotoConnected(false);
      toast.success('AT Protocol identity disconnected.');
      router.refresh();
    } catch (err) {
      console.error('AT Proto disconnect error:', err);
      toast.error('Failed to disconnect.');
    } finally {
      setAtprotoLoading(false);
    }
  }, [router, authenticatedApi]);

  // Account deletion state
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

  const handleAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.size > 5 * 1024 * 1024) {
        toast.error("Image too large. Maximum size is 5MB.");
        return;
      }
      if (!file.type.startsWith('image/')) {
        toast.error("Invalid file type. Please upload an image.");
        return;
      }
      setAvatarFile(file);
      setAvatarPreview(URL.createObjectURL(file));
    }
  };

  const onSubmit = async (data: ProfileFormData) => {
    if (!authUser) return;

    if (handleStatus === 'taken') {
      toast.error('Handle is already taken. Please choose a different one.');
      return;
    }

    try {
      let newAvatarUrl: string | undefined = undefined;

      if (avatarFile) {
        const fileExt = avatarFile.name.split('.').pop() || 'png';
        const storageRef = ref(storage, `avatars/${authUser.uid}_${Date.now()}.${fileExt}`);
        await uploadBytes(storageRef, avatarFile, { contentType: avatarFile.type });
        newAvatarUrl = await getDownloadURL(storageRef);
      }

      await authenticatedApi.patchData('/users/me', {
        handle: data.handle,
        displayName: data.displayName,
        bio: data.bio,
        website: data.website || '',
        links: data.links,
        showBlueskyPublicly: data.showBlueskyPublicly,
        ...(newAvatarUrl && { avatarUrl: newAvatarUrl }),
      });

      toast.success("Profile updated!");
      setAvatarFile(null);
      router.refresh();
    } catch (err) {
      console.error("Error updating profile:", err);
      toast.error((err as Error).message || "Failed to update profile.");
    }
  };

  // Phone linking state
  const [linkPhone, setLinkPhone] = useState('');
  const [linkOtp, setLinkOtp] = useState('');
  const [linkStep, setLinkStep] = useState<'idle' | 'phone' | 'otp' | 'linked'>('idle');
  const [linkLoading, setLinkLoading] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkVerificationId, setLinkVerificationId] = useState<string | null>(null);

  const hasPhone = !!(authUser?.phoneNumber || initialData.phoneNumber);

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
      const result = await authAdapter.linkPhone({ phoneNumber: `+1${digits}`, verifier: verifierResult.value });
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
      const result = await authAdapter.confirmLinkPhone({ confirmationId: linkVerificationId, code: linkOtp });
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

  const phoneNumber = authUser?.phoneNumber || initialData.phoneNumber;
  const displayAvatar = avatarPreview || initialData.avatarUrl;
  const isHandleMissing = !initialData.handle;

  return (
    <div className="space-y-6 animate-fade-in">

      {isHandleMissing && (
        <div className="p-4 bg-warning/10 border border-warning/20 rounded-lg flex items-start gap-3">
          <AlertCircle className="h-5 w-5 text-warning flex-shrink-0 mt-0.5" />
          <div className="text-sm text-warning">
            <p className="font-medium mb-1">Set your handle</p>
            <p>You haven&apos;t set a unique handle yet. Choose one below to create your public profile.</p>
          </div>
        </div>
      )}

      {/* Live public profile preview — scrolls inline with the form. (Was
          lg:sticky, but pinning it to the top covered too much of the scrolled
          view to be worth the always-visible preview.) */}
      <div>
        <ProfilePreview
          handle={watched.handle}
          displayName={watched.displayName}
          bio={watched.bio}
          avatarUrl={initialData.avatarUrl}
          avatarFile={avatarFile}
          website={watched.website}
          links={watched.links}
          bluesky={initialData.bluesky}
          showBlueskyPublicly={watched.showBlueskyPublicly}
        />
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
        {/* =========================================================
            Group 1 — How others see you
            ========================================================= */}
        <SettingsGroup
          title="How others see you"
          description="Everything in this section appears on your public profile."
        >
          {/* Avatar */}
          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Photo</label>
            <div className="flex items-center gap-4">
              <div className="relative group cursor-pointer flex-shrink-0" onClick={() => fileInputRef.current?.click()}>
                {displayAvatar ? (
                  <Image
                    src={displayAvatar}
                    alt="Avatar"
                    width={64}
                    height={64}
                    className="rounded-full object-cover h-16 w-16 border-2 border-border"
                  />
                ) : (
                  <div className="h-16 w-16 rounded-full bg-secondary flex items-center justify-center border-2 border-border">
                    <User className="h-7 w-7 text-muted-foreground" />
                  </div>
                )}
                <div className="absolute inset-0 bg-black/40 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                  <Camera className="h-4 w-4 text-white" />
                </div>
                <input
                  type="file"
                  ref={fileInputRef}
                  className="hidden"
                  accept="image/*"
                  onChange={handleAvatarChange}
                />
              </div>
              <HelpText>Click the avatar to upload. Up to 5MB. Visible to everyone.</HelpText>
            </div>
          </div>

          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Display name</label>
            <Input
              {...register('displayName')}
              data-testid="settings-displayname-input"
              className="bg-background"
              placeholder="Your name"
            />
            <HelpText>
              Shown at the top of your public page. Falls back to your @handle when empty.
            </HelpText>
            {errors.displayName && (
              <p className="text-xs text-destructive mt-1">{errors.displayName.message}</p>
            )}
          </div>

          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Handle</label>
            <div className="relative">
              <span className="absolute left-3 top-2.5 text-muted-foreground">@</span>
              <Input
                {...register('handle', {
                  onChange: (e) => {
                    const val = e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '');
                    setValue('handle', val);
                  },
                })}
                data-testid="settings-handle-input"
                className="pl-7 bg-background"
                placeholder="username"
              />
              {handleStatus === 'checking' && (
                <Loader2 className="absolute right-3 top-2.5 h-4 w-4 animate-spin text-muted-foreground" />
              )}
              {handleStatus === 'available' && (
                <CheckCircle className="absolute right-3 top-2.5 h-4 w-4 text-success" />
              )}
              {handleStatus === 'taken' && (
                <AlertCircle className="absolute right-3 top-2.5 h-4 w-4 text-destructive" />
              )}
            </div>
            <HelpText>
              Your public URL is <span className="font-mono text-foreground">{APP_CONFIG.PUBLIC_HOST}/@{handle || 'yourhandle'}</span>. Lowercase letters, numbers, underscores.
            </HelpText>
            {errors.handle && (
              <p className="text-xs text-destructive mt-1">{errors.handle.message}</p>
            )}
            {!errors.handle && handleStatus === 'taken' && (
              <p className="text-xs text-destructive mt-1">This handle is already taken.</p>
            )}
            {!errors.handle && handleStatus === 'available' && (
              <p className="text-xs text-success mt-1">Handle is available!</p>
            )}
          </div>

          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Bio</label>
            <Textarea
              {...register('bio')}
              placeholder="A short blurb introducing yourself…"
              data-testid="settings-bio-input"
              className="resize-none text-sm bg-background"
              rows={3}
            />
            <HelpText>Up to 500 characters. Sits under your name on your public page.</HelpText>
            {errors.bio && (
              <p className="text-xs text-destructive mt-1">{errors.bio.message}</p>
            )}
          </div>

          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Website</label>
            <Input
              {...register('website')}
              type="url"
              placeholder="https://example.com"
              data-testid="settings-website-input"
              className="bg-background"
            />
            <HelpText>Optional. Surfaced as a link under your bio.</HelpText>
            {errors.website && (
              <p className="text-xs text-destructive mt-1">{errors.website.message}</p>
            )}
          </div>

          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Links</label>
            <div className="space-y-2">
              {linkFields.map((field, index) => (
                <div key={field.id} className="flex gap-2 items-start">
                  <Input
                    {...register(`links.${index}.label`)}
                    placeholder="Label"
                    className="bg-background flex-shrink-0 max-w-[140px]"
                  />
                  <Input
                    {...register(`links.${index}.url`)}
                    type="url"
                    placeholder="https://…"
                    className="bg-background flex-1"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => removeLink(index)}
                    aria-label="Remove link"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              {linkFields.length < 5 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => appendLink({ label: '', url: '' })}
                >
                  <LinkIcon className="h-3.5 w-3.5 mr-1.5" />
                  Add link
                </Button>
              )}
            </div>
            <HelpText>Up to 5 labeled links (e.g. &ldquo;Podcast&rdquo;, &ldquo;YouTube&rdquo;).</HelpText>
            {errors.links?.root && (
              <p className="text-xs text-destructive mt-1">{errors.links.root.message}</p>
            )}
          </div>

          {/* Bluesky public-display toggle — only meaningful when Bluesky is linked */}
          <div className="pt-2 border-t border-border">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                {...register('showBlueskyPublicly')}
                disabled={!initialData.bluesky?.handle}
                className="mt-1 h-4 w-4 rounded border-border accent-primary"
                data-testid="settings-show-bluesky-input"
              />
              <div>
                <p className="text-sm font-medium text-foreground">Show my Bluesky on my public profile</p>
                <HelpText>
                  {initialData.bluesky?.handle
                    ? <>When enabled, <span className="font-mono">@{initialData.bluesky.handle}</span> appears under your bio with a link to your Bluesky page.</>
                    : <>Link a Bluesky identity in <em>Account &amp; identities</em> below, then come back here to toggle this on.</>}
                </HelpText>
              </div>
            </label>
          </div>

          <Button type="submit" disabled={isSubmitting || handleStatus === 'taken'} className="w-full" data-testid="settings-save-button">
            {isSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {isSubmitting ? 'Saving...' : 'Save public profile'}
          </Button>
        </SettingsGroup>
      </form>

      {/* =========================================================
          Channels — inbound & outbound spine (Phase 1, read-model).
          The "Configure ›" rows anchor to the per-channel setup
          controls below (#channel-phone / #channel-sip), and the
          Bluesky row points at the identity link in Account & identities
          (#channel-bluesky).
          ========================================================= */}
      <ChannelsOverview />

      {/* =========================================================
          Channel setup — the per-channel configuration the
          "Configure ›" rows above anchor to. Inbound call routing
          only; none of this appears on your public profile.
          ========================================================= */}
      <SettingsGroup
        title="Channel setup"
        description="Configure how calls route into your inbox. None of this appears on your public profile."
      >
        {/* Call Forwarding — nested operational wizard */}
        <div id="channel-phone" className="scroll-mt-4">
          <p className="text-sm font-medium text-foreground mb-1">Call forwarding</p>
          <HelpText>Forward missed personal calls to your Vox Pop inbox. Private routing only — your phone number is not exposed publicly.</HelpText>
          <div className="mt-3">
            <CallForwardingSetup />
          </div>
        </div>

        {/* Advanced — SIP */}
        <Separator />
        <div id="channel-sip" className="scroll-mt-4">
          <button
            onClick={() => setShowAdvanced(!showAdvanced)}
            className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors w-full"
          >
            {showAdvanced ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            Advanced — SIP address
          </button>

          {showAdvanced && (
            <div className="mt-4 space-y-4 animate-in fade-in slide-in-from-top-2 duration-200">
              <div className="p-4 rounded-lg border border-border bg-muted/30 space-y-2">
                <p className="text-sm font-medium text-foreground">SIP Address</p>
                <HelpText>Use this in a VoIP softphone to receive calls to your Vox Pop inbox.</HelpText>
                <code className="block w-full p-2 bg-background rounded text-xs font-mono select-all border">
                  sip:{handle || 'username'}@{APP_CONFIG.DOMAIN}
                </code>
              </div>
            </div>
          )}
        </div>
      </SettingsGroup>

      {/* =========================================================
          Account & identities — sign-in credentials, linked
          identities, org memberships, and account actions. None of
          this appears on your public profile. (Note: "phone" lives
          here as a *sign-in* credential; phone-as-a-channel — call
          forwarding — is under Channel setup above, mirroring the way
          Bluesky's identity link is separate from its publishing
          channel.)
          ========================================================= */}
      <SettingsGroup
        title="Account & identities"
        description="Sign-in, notifications, linked identities, and your teams. None of this appears on your public profile."
      >
        {/* Email — private */}
        <div>
          <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Email</label>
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
          <HelpText>Private. Used for account recovery and org invites only.</HelpText>
        </div>

        <Separator />

        {/* Notifications */}
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-foreground">Push notifications</p>
            <HelpText>Browser alerts when someone replies to one of your prompts.</HelpText>
          </div>
          <EnableNotificationsButton />
        </div>

        {/* Phone — sign-in credential (distinct from call forwarding above) */}
        {!hasPhone && linkStep !== 'linked' && (
          <>
            <Separator />
            <div className="space-y-3">
              <div className="flex items-start gap-3">
                <Phone className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
                <div>
                  <p className="text-sm font-medium text-foreground">Link phone number</p>
                  <HelpText>Sign in from the mobile app with your phone number.</HelpText>
                </div>
              </div>

              {linkError && (
                <div className="p-3 bg-destructive/10 text-destructive text-sm rounded-md">
                  {linkError}
                </div>
              )}

              {linkStep === 'idle' && (
                <Button variant="outline" size="sm" onClick={() => setLinkStep('phone')}>
                  Add phone number
                </Button>
              )}

              {linkStep === 'phone' && (
                <div className="space-y-3">
                  <div className="flex gap-2">
                    <div className="flex items-center px-3 border rounded-md bg-muted text-sm h-9">+1</div>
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
                      {linkLoading ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
                      Send code
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => { setLinkStep('idle'); setLinkError(null); }}>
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
                      {linkLoading ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
                      Link phone
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => { setLinkStep('phone'); setLinkOtp(''); setLinkError(null); }}>
                      Different number
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        {linkStep === 'linked' && (
          <>
            <Separator />
            <div className="p-3 rounded-lg border border-success/20 bg-success/5 flex items-center gap-3">
              <CheckCircle className="h-5 w-5 text-success flex-shrink-0" />
              <p className="text-sm text-success">Phone number linked. You can now sign in with your phone on the mobile app.</p>
            </div>
          </>
        )}

        {phoneNumber && (
          <>
            <Separator />
            <div className="flex items-start gap-3">
              <Phone className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
              <div>
                <p className="text-sm font-medium text-foreground">Phone on file</p>
                <p className="text-xs text-muted-foreground font-mono">{phoneNumber}</p>
                <HelpText>Used for sign-in. Never shown publicly.</HelpText>
              </div>
            </div>
          </>
        )}

        <Separator />

        {/* Bluesky — identity link (the publishing channel is the outbound row above) */}
        <div id="channel-bluesky" className="space-y-3 scroll-mt-4">
          <div className="flex items-center gap-3">
            <Globe className="h-5 w-5 text-muted-foreground flex-shrink-0" />
            <div>
              <p className="text-sm font-medium text-foreground">AT Protocol / Bluesky</p>
              <HelpText>
                {atprotoConnected && initialData.bluesky?.handle
                  ? <>Connected as @{initialData.bluesky.handle}. Toggle &ldquo;Show my Bluesky&rdquo; above to surface it publicly.</>
                  : 'Link your decentralized identity. By default it stays private — you choose whether to surface it on your public profile.'}
              </HelpText>
            </div>
          </div>

          {atprotoConnected && initialData.bluesky?.handle ? (
            <div className="flex items-center justify-between p-3 rounded-lg border border-success/20 bg-success/5">
              <div className="flex items-center gap-2">
                <CheckCircle className="h-4 w-4 text-success flex-shrink-0" />
                <span className="text-sm text-success">@{initialData.bluesky.handle}</span>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive"
                onClick={handleAtprotoDisconnect}
                disabled={atprotoLoading}
              >
                {atprotoLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Disconnect'}
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex gap-2">
                <Input
                  type="text"
                  placeholder="yourname.bsky.social"
                  value={atprotoHandle}
                  onChange={(e) => setAtprotoHandle(e.target.value.toLowerCase().trim())}
                  className="h-9"
                />
                <Button
                  size="sm"
                  onClick={handleAtprotoConnect}
                  disabled={atprotoLoading || !atprotoHandle.trim()}
                  className="flex-shrink-0"
                >
                  {atprotoLoading ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
                  Connect
                </Button>
              </div>
            </div>
          )}
        </div>

        {organizations.length > 0 && (
          <>
            <Separator />
            <div className="space-y-3">
              <div>
                <p className="text-sm font-medium text-foreground">Organizations</p>
                <HelpText>Teams and communities you belong to. Membership is shown on team pages, not your personal profile.</HelpText>
              </div>
              {organizations.map((org) => (
                <div key={org.id} className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-full bg-secondary flex items-center justify-center flex-shrink-0 border border-border">
                    {org.avatarUrl ? (
                      <Image src={org.avatarUrl} alt={org.name} width={36} height={36} className="rounded-full object-cover" />
                    ) : (
                      <Building2 className="h-4 w-4 text-muted-foreground" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground truncate">{org.name}</p>
                    <p className="text-xs text-muted-foreground">@{org.slug} &middot; {org.role}</p>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        <Separator />

        {/* Account actions */}
        <Button
          onClick={handleLogout}
          variant="ghost"
          data-testid="settings-logout-button"
          className="w-full text-destructive hover:text-destructive hover:bg-destructive/10"
        >
          <LogOut className="mr-2 h-4 w-4" />
          Log out
        </Button>

        <Separator />

        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Trash2 className="h-5 w-5 text-muted-foreground flex-shrink-0" />
            <div>
              <p className="text-sm font-medium text-foreground">Delete account</p>
              <HelpText>Deactivates your account and releases your handle. Your prompts and replies stay visible, unlinked from a profile.</HelpText>
            </div>
          </div>
          <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
            <DialogTrigger asChild>
              <Button variant="outline" size="sm" className="text-destructive border-destructive/30 hover:bg-destructive/10">
                Delete
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <div className="mx-auto bg-destructive/10 w-12 h-12 rounded-full flex items-center justify-center mb-2">
                  <AlertTriangle className="h-6 w-6 text-destructive" />
                </div>
                <DialogTitle className="text-center">Delete your account?</DialogTitle>
                <DialogDescription className="text-center">
                  This will deactivate your account and release your handle. Your prompts and replies will remain
                  visible but will no longer be linked to an active profile. This action cannot be easily undone.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter className="gap-2 sm:justify-center mt-4">
                <Button variant="outline" onClick={() => setDeleteDialogOpen(false)} disabled={deleteLoading}>
                  Cancel
                </Button>
                <Button variant="destructive" onClick={handleDeleteAccount} disabled={deleteLoading}>
                  {deleteLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                  I understand, delete my account
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </SettingsGroup>
    </div>
  );
}
