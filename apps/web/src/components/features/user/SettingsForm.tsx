'use client';

import React, { useState, useRef, useCallback, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';
import type { ProfileView } from 'shared/types';
import { storage, RecaptchaVerifier } from '@/lib/firebase/client';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { LogOut, User, Camera, Loader2, AlertCircle, Phone, CheckCircle, ChevronDown, ChevronUp, Globe, Trash2, AlertTriangle, Building2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { EnableNotificationsButton } from '@/components/notifications/NotificationManager';
import { toast } from 'sonner';
import Image from 'next/image';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { api } from '@/lib/api/client';
import { APP_CONFIG } from '@/config/app';
import CallForwardingSetup from './CallForwardingSetup';

const ProfileSchema = z.object({
  handle: z.string()
    .min(3, 'Handle must be at least 3 characters')
    .regex(/^[a-z0-9_]+$/, 'Only lowercase letters, numbers, and underscores'),
  bio: z.string().max(500, 'Bio must be under 500 characters').optional().default(''),
  email: z.string().email('Enter a valid email address').optional().or(z.literal('')),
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

export interface OrgOption {
  id: string;
  name: string;
  slug: string;
  role: string;
  avatarUrl?: string;
}

export default function SettingsForm({ initialData, organizations = [] }: { initialData: ProfileView; organizations?: OrgOption[] }) {
  const { user: authUser, logout: firebaseLogout, auth, authService, authenticatedApi } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();

  // AT Protocol connection state
  const [atprotoHandle, setAtprotoHandle] = useState('');
  const [atprotoLoading, setAtprotoLoading] = useState(false);
  const [atprotoConnected, setAtprotoConnected] = useState(!!initialData.bluesky?.handle);

  // Show toast on return from AT Proto OAuth callback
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

  const defaultHandle = initialData.handle || authUser?.displayName?.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase() || '';

  const {
    register,
    handleSubmit,
    watch,
    formState: { isSubmitting, errors },
    setValue,
  } = useForm<ProfileFormData>({
    resolver: zodResolver(ProfileSchema),
    defaultValues: {
      handle: defaultHandle,
      bio: initialData.bio || '',
      email: initialData.email || '',
    },
  });

  const handle = watch('handle');

  // Debounced handle availability check
  const [handleStatus, setHandleStatus] = useState<'idle' | 'checking' | 'available' | 'taken'>('idle');
  const handleCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (handleCheckTimerRef.current) clearTimeout(handleCheckTimerRef.current);

    if (!handle || handle.length < 3 || handle === initialData.handle) {
      setHandleStatus('idle');
      return;
    }

    setHandleStatus('checking');
    handleCheckTimerRef.current = setTimeout(async () => {
      try {
        const data = await authenticatedApi.get<{ available: boolean }>(`/users/me/handle/available?candidate=${encodeURIComponent(handle)}`);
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
      await firebaseLogout();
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
      const data = await api.post<{ url: string }>('/atproto/authorize', { handle: atprotoHandle.trim() });
      // Full page redirect to the PDS authorization page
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
      await api.post('/atproto/disconnect');
      setAtprotoConnected(false);
      toast.success('AT Protocol identity disconnected.');
      router.refresh();
    } catch (err) {
      console.error('AT Proto disconnect error:', err);
      toast.error('Failed to disconnect.');
    } finally {
      setAtprotoLoading(false);
    }
  }, [router]);

  // Account deletion state
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const handleDeleteAccount = useCallback(async () => {
    setDeleteLoading(true);
    try {
      await authenticatedApi.post('/users/me/delete', { confirm: true });
      toast.success('Account deactivated.');
      await firebaseLogout();
      router.push('/');
    } catch (err) {
      console.error('Delete account error:', err);
      toast.error(err instanceof Error ? err.message : 'Failed to delete account');
    } finally {
      setDeleteLoading(false);
      setDeleteDialogOpen(false);
    }
  }, [firebaseLogout, router, authenticatedApi]);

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
      let newAvatarUrl = undefined;

      if (avatarFile) {
        const fileExt = avatarFile.name.split('.').pop() || 'png';
        const storageRef = ref(storage, `avatars/${authUser.uid}_${Date.now()}.${fileExt}`);
        await uploadBytes(storageRef, avatarFile, {
          contentType: avatarFile.type
        });
        newAvatarUrl = await getDownloadURL(storageRef);
      }

      await authenticatedApi.patch('/users/me', {
        handle: data.handle,
        bio: data.bio,
        ...(data.email && { email: data.email }),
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
  const recaptchaRef = useRef<HTMLDivElement>(null);
  const recaptchaVerifierRef = useRef<InstanceType<typeof RecaptchaVerifier> | null>(null);

  const hasPhone = !!(authUser?.phoneNumber || initialData.phoneNumber);

  const handleSendLinkOtp = useCallback(async () => {
    if (!authService || !auth) return;
    const digits = linkPhone.replace(/\D/g, '');
    if (digits.length !== 10) {
      setLinkError('Please enter a 10-digit US phone number.');
      return;
    }
    setLinkLoading(true);
    setLinkError(null);
    try {
      if (!recaptchaVerifierRef.current && recaptchaRef.current) {
        recaptchaVerifierRef.current = new RecaptchaVerifier(auth, recaptchaRef.current, { size: 'invisible' });
      }
      const confirmation = await authService.signInWithPhoneNumber(`+1${digits}`, recaptchaVerifierRef.current!);
      setLinkVerificationId(confirmation.verificationId);
      setLinkStep('otp');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to send code';
      setLinkError(msg.includes('too-many-requests') ? 'Too many attempts. Please wait.' : msg);
      recaptchaVerifierRef.current = null;
    } finally {
      setLinkLoading(false);
    }
  }, [authService, auth, linkPhone]);

  const handleVerifyAndLinkPhone = useCallback(async () => {
    if (!authService || !authUser || !linkVerificationId) return;
    if (linkOtp.length !== 6) {
      setLinkError('Please enter the 6-digit code.');
      return;
    }
    setLinkLoading(true);
    setLinkError(null);
    try {
      const credential = authService.createPhoneCredential(linkVerificationId, linkOtp);
      await authService.linkWithCredential(authUser, credential);
      setLinkStep('linked');
      toast.success('Phone number linked!');
      router.refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to link';
      if (msg.includes('invalid-verification-code')) {
        setLinkError('Incorrect code. Please try again.');
        setLinkOtp('');
      } else if (msg.includes('credential-already-in-use')) {
        setLinkError('This phone number is already linked to another account.');
      } else {
        setLinkError(msg);
      }
    } finally {
      setLinkLoading(false);
    }
  }, [authService, authUser, linkVerificationId, linkOtp, router]);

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

      {/* Profile Group */}
      <SettingsGroup title="Profile" description="Your public identity on Vox Pop">
        {/* Avatar */}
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
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">
              {handle ? `${APP_CONFIG.DOMAIN}/@${handle}` : 'Set your handle below'}
            </p>
            {phoneNumber && (
              <p className="text-xs text-muted-foreground">{phoneNumber}</p>
            )}
          </div>
        </div>

        {/* Form Fields */}
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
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
              placeholder="Tell us about yourself..."
              data-testid="settings-bio-input"
              className="resize-none text-sm bg-background"
              rows={3}
            />
            {errors.bio && (
              <p className="text-xs text-destructive mt-1">{errors.bio.message}</p>
            )}
          </div>

          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Email</label>
            <Input
              {...register('email')}
              type="email"
              placeholder="you@example.com"
              data-testid="settings-email-input"
              className="bg-background"
            />
            <p className="text-xs text-muted-foreground mt-1">Optional. Used for account recovery and org invites.</p>
            {errors.email && (
              <p className="text-xs text-destructive mt-1">{errors.email.message}</p>
            )}
          </div>

          <Button type="submit" disabled={isSubmitting || handleStatus === 'taken'} className="w-full" data-testid="settings-save-button">
            {isSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {isSubmitting ? 'Saving...' : 'Save Profile'}
          </Button>
        </form>
      </SettingsGroup>

      {/* Phone & Notifications Group */}
      <SettingsGroup title="Phone & Notifications" description="How you sign in and get notified">
        {/* Notifications */}
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-foreground">Push Notifications</p>
            <p className="text-xs text-muted-foreground">Get notified about new replies</p>
          </div>
          <EnableNotificationsButton />
        </div>

        {/* Phone Linking */}
        {!hasPhone && linkStep !== 'linked' && (
          <>
            <div className="h-px bg-border" />
            <div className="space-y-3">
              <div className="flex items-start gap-3">
                <Phone className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
                <div>
                  <p className="text-sm font-medium text-foreground">Link Phone Number</p>
                  <p className="text-xs text-muted-foreground">Sign in from the mobile app with your phone</p>
                </div>
              </div>

              {linkError && (
                <div className="p-3 bg-destructive/10 text-destructive text-sm rounded-md">
                  {linkError}
                </div>
              )}

              {linkStep === 'idle' && (
                <Button variant="outline" size="sm" onClick={() => setLinkStep('phone')}>
                  Add Phone Number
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
                      Send Code
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => { setLinkStep('idle'); setLinkError(null); }}>
                      Cancel
                    </Button>
                  </div>
                  <div ref={recaptchaRef} />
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
                      Link Phone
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
            <div className="h-px bg-border" />
            <div className="p-3 rounded-lg border border-success/20 bg-success/5 flex items-center gap-3">
              <CheckCircle className="h-5 w-5 text-success flex-shrink-0" />
              <p className="text-sm text-success">Phone number linked! You can now sign in with your phone on the mobile app.</p>
            </div>
          </>
        )}

        {/* Advanced — SIP */}
        <div className="h-px bg-border" />
        <div>
          <button
            onClick={() => setShowAdvanced(!showAdvanced)}
            className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors w-full"
          >
            {showAdvanced ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            Advanced
          </button>

          {showAdvanced && (
            <div className="mt-4 space-y-4 animate-in fade-in slide-in-from-top-2 duration-200">
              <div className="p-4 rounded-lg border border-border bg-muted/30 space-y-2">
                <p className="text-sm font-medium text-foreground">SIP Address</p>
                <p className="text-xs text-muted-foreground">Use this in a VoIP softphone to receive calls to your Vox Pop inbox.</p>
                <code className="block w-full p-2 bg-background rounded text-xs font-mono select-all border">
                  sip:{handle || 'username'}@{APP_CONFIG.DOMAIN}
                </code>
              </div>
            </div>
          )}
        </div>
      </SettingsGroup>

      {/* Call Forwarding Group */}
      <SettingsGroup title="Call Forwarding" description="Forward missed calls to your VoxPop inbox">
        <CallForwardingSetup />
      </SettingsGroup>

      {/* Connected Accounts Group */}
      <SettingsGroup title="Connected Accounts" description="Link external services to your profile">
        <div className="space-y-3">
          <div className="flex items-center gap-3">
            <Globe className="h-5 w-5 text-muted-foreground flex-shrink-0" />
            <div>
              <p className="text-sm font-medium text-foreground">AT Protocol / Bluesky</p>
              <p className="text-xs text-muted-foreground">
                {atprotoConnected && initialData.bluesky?.handle
                  ? `Connected as @${initialData.bluesky.handle}`
                  : 'Link your decentralized identity'}
              </p>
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
              <p className="text-xs text-muted-foreground">
                Enter your Bluesky handle to link your AT Protocol identity.
              </p>
            </div>
          )}
        </div>
      </SettingsGroup>

      {/* Organizations Group */}
      {organizations.length > 0 && (
        <SettingsGroup title="Organizations" description="Teams and communities you belong to">
          <div className="space-y-3">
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
        </SettingsGroup>
      )}

      {/* Account Group */}
      <SettingsGroup title="Account">
        <Button
          onClick={handleLogout}
          variant="ghost"
          data-testid="settings-logout-button"
          className="w-full text-destructive hover:text-destructive hover:bg-destructive/10"
        >
          <LogOut className="mr-2 h-4 w-4" />
          Log Out
        </Button>

        <div className="h-px bg-border" />

        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Trash2 className="h-5 w-5 text-muted-foreground flex-shrink-0" />
            <div>
              <p className="text-sm font-medium text-foreground">Delete Account</p>
              <p className="text-xs text-muted-foreground">Deactivate your account and release your handle</p>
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
