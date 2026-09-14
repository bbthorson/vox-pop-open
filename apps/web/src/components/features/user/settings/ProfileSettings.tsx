'use client';

import React, { useState, useRef, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { useForm, useFieldArray } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { AlertCircle, Camera, CheckCircle, Link as LinkIcon, Loader2, User, X } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { uploadAvatarViaBff } from '@vox-pop/bff-client/upload-avatar';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Textarea } from '@vox-pop/ui/components/ui/textarea';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import type { ProfileView } from 'shared/types/views';
import {
  AVATAR_MIME_TYPES,
  HANDLE_CHECK_DEBOUNCE_MS,
  PROFILE_LIMITS,
  ProfileFormSchema,
  getSettingsItem,
  isAllowedAvatarType,
  normalizeHandle,
  shouldCheckHandle,
  type HandleAvailability,
  type ProfileFormValues,
} from 'shared/types/settings';
import { ProfilePreview } from '../ProfilePreview';
import { Field, HelpText, SettingsGroup } from './primitives';

/**
 * Public profile settings — the "how others see you" half of the old
 * `SettingsForm`, now on its own screen at `/settings/profile`.
 *
 * Every field here is published; nothing operational lives on this screen. That
 * single rule is what makes the live `ProfilePreview` at the top honest — it
 * shows the *entire* output of this form, so there's no longer a preview
 * sitting above controls that don't affect it.
 *
 * Schema, limits, and handle normalization come from `shared/types/settings`
 * so `apps/mobile` validates identically without re-deriving the rules — and so
 * do the two group headings, via `getSettingsItem`. Both items here share one
 * react-hook-form instance, so unlike the account screen this cannot be a
 * `.map()` over the item list; the lookup is what keeps the headings honest
 * anyway.
 */
export default function ProfileSettings({ initialData }: { initialData: ProfileView }) {
  const authState = useAuthState();
  const authUser = authState.status === 'signed-in' ? authState.user : null;
  const authenticatedApi = useAuthenticatedApi();
  const router = useRouter();

  // Bluesky is the sign-in identity (login is Bluesky-only, PR #642), so it is
  // never "connected" from settings — it's simply present. The read-only fact
  // lives under Account; only the publish-it toggle belongs on this screen.
  const blueskyHandle = initialData.bluesky?.handle;

  const {
    register,
    handleSubmit,
    watch,
    formState: { isSubmitting, errors },
    setValue,
    control,
  } = useForm<ProfileFormValues>({
    resolver: zodResolver(ProfileFormSchema),
    defaultValues: {
      handle: initialData.handle || '',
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
  const handle = watched.handle;

  const identityItem = getSettingsItem('profile', 'identity');
  const linksItem = getSettingsItem('profile', 'links');

  // Debounced handle-availability check.
  const [handleStatus, setHandleStatus] = useState<HandleAvailability>('idle');
  const handleCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (handleCheckTimerRef.current) clearTimeout(handleCheckTimerRef.current);

    // `shouldCheckHandle` covers too-short and unchanged in one place, shared
    // with mobile so neither app spends requests the other wouldn't.
    if (!shouldCheckHandle(handle, initialData.handle)) {
      setHandleStatus('idle');
      return;
    }

    setHandleStatus('checking');
    handleCheckTimerRef.current = setTimeout(async () => {
      try {
        const data = await authenticatedApi.getData<{ available: boolean }>(
          `/users/me/handle/available?candidate=${encodeURIComponent(handle)}`,
        );
        setHandleStatus(data.available ? 'available' : 'taken');
      } catch {
        setHandleStatus('idle');
      }
    }, HANDLE_CHECK_DEBOUNCE_MS);

    return () => {
      if (handleCheckTimerRef.current) clearTimeout(handleCheckTimerRef.current);
    };
  }, [handle, initialData.handle, authenticatedApi]);

  // Avatar state.
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > PROFILE_LIMITS.avatarMaxBytes) {
      toast.error('Image too large. Maximum size is 5MB.');
      return;
    }
    // The accepted set is the endpoint's, shared rather than restated: a bare
    // `image/*` gate here accepts the HEIC a phone browser offers and then eats
    // a 400 from `POST /users/me/avatar`.
    if (!isAllowedAvatarType(file.type)) {
      toast.error('Invalid file type. Upload a JPEG, PNG, WebP, or GIF.');
      return;
    }
    setAvatarFile(file);
    setAvatarPreview(URL.createObjectURL(file));
  };

  const onSubmit = async (data: ProfileFormValues) => {
    if (!authUser) return;

    if (handleStatus === 'taken') {
      toast.error('Handle is already taken. Please choose a different one.');
      return;
    }

    try {
      let newAvatarUrl: string | undefined = undefined;

      if (avatarFile) {
        // The BFF derives the object key from the authenticated viewer, so the
        // client no longer names the storage path (or touches firebase/storage).
        newAvatarUrl = await uploadAvatarViaBff(avatarFile, authenticatedApi.raw);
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

      toast.success('Profile updated!');
      setAvatarFile(null);
      router.refresh();
    } catch (err) {
      console.error('Error updating profile:', err);
      toast.error((err as Error).message || 'Failed to update profile.');
    }
  };

  const displayAvatar = avatarPreview || initialData.avatarUrl;

  return (
    <div className="space-y-6">
      {!initialData.handle && (
        <div className="flex items-start gap-3 rounded-lg border border-warning/20 bg-warning/10 p-4">
          <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-warning" />
          <div className="text-sm text-warning">
            <p className="mb-1 font-medium">Set your handle</p>
            <p>You haven&apos;t set a unique handle yet. Choose one below to create your public profile.</p>
          </div>
        </div>
      )}

      {/* The preview leads, because on this screen it is a complete rendering of
          the form's output — every control below feeds it. */}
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

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
        <SettingsGroup title={identityItem.label} description={identityItem.blurb}>
          <Field label="Photo">
            <div className="flex items-center gap-4">
              {/* A real <button>, not a `cursor-pointer` div. The div form was
                  unreachable by keyboard and had no accessible name — carried
                  as D4 in June's audit and M1 in July's. The hidden input stays
                  a sibling rather than a child, so a click on the button is not
                  re-dispatched into it. */}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                aria-label={displayAvatar ? 'Change profile photo' : 'Upload a profile photo'}
                data-testid="settings-avatar-button"
                className="group relative flex-shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                {displayAvatar ? (
                  <Image
                    src={displayAvatar}
                    alt=""
                    width={64}
                    height={64}
                    className="h-16 w-16 rounded-full border-2 border-border object-cover"
                  />
                ) : (
                  <div className="flex h-16 w-16 items-center justify-center rounded-full border-2 border-border bg-secondary">
                    <User className="h-7 w-7 text-muted-foreground" aria-hidden />
                  </div>
                )}
                <div className="absolute inset-0 flex items-center justify-center rounded-full bg-overlay/40 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                  <Camera className="h-4 w-4 text-overlay-foreground" aria-hidden />
                </div>
              </button>
              {/* The picker offers exactly what the endpoint stores. A bare
                  `image/*` let a phone hand back HEIC, which `isAllowedAvatarType`
                  then rejected — a file chosen and refused, for no reason the
                  user could see beforehand. */}
              <input
                type="file"
                ref={fileInputRef}
                className="hidden"
                accept={AVATAR_MIME_TYPES.join(',')}
                onChange={handleAvatarChange}
              />
              <HelpText>Click the avatar to upload. Up to 5MB. Visible to everyone.</HelpText>
            </div>
          </Field>

          <Field
            label="Display name"
            help={
              <CharacterCount
                value={watched.displayName}
                max={PROFILE_LIMITS.displayNameMaxLength}
                help="Shown at the top of your public page. Falls back to your @handle when empty."
              />
            }
            error={errors.displayName?.message}
          >
            <Input
              {...register('displayName')}
              data-testid="settings-displayname-input"
              className="bg-background"
              placeholder="Your name"
            />
          </Field>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-muted-foreground">Handle</label>
            <div className="relative">
              <span className="absolute left-3 top-2.5 text-muted-foreground">@</span>
              <Input
                {...register('handle', {
                  // Normalize per-keystroke so the visible value is always one
                  // the schema accepts, rather than silently rewriting on save.
                  onChange: (e) => setValue('handle', normalizeHandle(e.target.value)),
                })}
                data-testid="settings-handle-input"
                className="bg-background pl-7"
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
              Your public URL is{' '}
              <span className="font-mono text-foreground">
                {APP_CONFIG.PUBLIC_HOST}/@{handle || 'yourhandle'}
              </span>
              . Lowercase letters, numbers, underscores.
            </HelpText>
            {errors.handle && <p className="mt-1 text-xs text-destructive">{errors.handle.message}</p>}
            {!errors.handle && handleStatus === 'taken' && (
              <p className="mt-1 text-xs text-destructive">This handle is already taken.</p>
            )}
            {!errors.handle && handleStatus === 'available' && (
              <p className="mt-1 text-xs text-success">Handle is available!</p>
            )}
          </div>
        </SettingsGroup>

        <SettingsGroup title={linksItem.label} description={linksItem.blurb}>
          <Field
            label="Bio"
            help={
              <CharacterCount
                value={watched.bio}
                max={PROFILE_LIMITS.bioMaxLength}
                help="Sits under your name on your public page."
              />
            }
            error={errors.bio?.message}
          >
            <Textarea
              {...register('bio')}
              placeholder="A short blurb introducing yourself…"
              data-testid="settings-bio-input"
              className="resize-none bg-background text-sm"
              rows={3}
            />
          </Field>

          <Field
            label="Website"
            help="Optional. Surfaced as a link under your bio."
            error={errors.website?.message}
          >
            <Input
              {...register('website')}
              type="url"
              placeholder="https://example.com"
              data-testid="settings-website-input"
              className="bg-background"
            />
          </Field>

          <Field
            label="Links"
            help={`Up to ${PROFILE_LIMITS.maxLinks} labelled links (e.g. “Podcast”, “YouTube”).`}
            error={errors.links?.root?.message}
          >
            <div className="space-y-2">
              {linkFields.map((field, index) => (
                <div key={field.id} className="flex items-start gap-2">
                  <Input
                    {...register(`links.${index}.label`)}
                    placeholder="Label"
                    className="max-w-[140px] flex-shrink-0 bg-background"
                  />
                  <Input
                    {...register(`links.${index}.url`)}
                    type="url"
                    placeholder="https://…"
                    className="flex-1 bg-background"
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
              {linkFields.length < PROFILE_LIMITS.maxLinks && (
                <Button type="button" variant="outline" size="sm" onClick={() => appendLink({ label: '', url: '' })}>
                  <LinkIcon className="mr-1.5 h-3.5 w-3.5" />
                  Add link
                </Button>
              )}
            </div>
          </Field>

          {/* Bluesky publish toggle. Bluesky is the sign-in identity, so a handle
              is expected; the guard stays only as defensive cover. */}
          <label className="flex cursor-pointer items-start gap-3 border-t border-border pt-4">
            <input
              type="checkbox"
              {...register('showBlueskyPublicly')}
              disabled={!blueskyHandle}
              className="mt-1 h-4 w-4 rounded border-border accent-primary"
              data-testid="settings-show-bluesky-input"
            />
            <div>
              <p className="text-sm font-medium text-foreground">Show my Bluesky on my public profile</p>
              <HelpText>
                {blueskyHandle ? (
                  <>
                    When enabled, <span className="font-mono">@{blueskyHandle}</span> appears under your bio with a
                    link to your Bluesky page.
                  </>
                ) : (
                  <>Available once your Bluesky sign-in identity is on file.</>
                )}
              </HelpText>
            </div>
          </label>
        </SettingsGroup>

        <Button
          type="submit"
          disabled={isSubmitting || handleStatus === 'taken'}
          className="w-full"
          data-testid="settings-save-button"
        >
          {isSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          {isSubmitting ? 'Saving...' : 'Save public profile'}
        </Button>
      </form>
    </div>
  );
}

/**
 * Help text with a live `n/max` counter.
 *
 * `PROFILE_LIMITS` is exported with the note "so UI can render counters without
 * re-deriving them", and nothing rendered one — so the only feedback on an
 * over-long bio was a validation error at submit, after the user had already
 * written it. Turns destructive at the limit rather than past it, since the
 * schema rejects at `max + 1`.
 */
function CharacterCount({
  value,
  max,
  help,
}: {
  value: string | undefined;
  max: number;
  help: string;
}) {
  const used = value?.length ?? 0;
  return (
    <span className="flex items-baseline justify-between gap-3">
      <span>{help}</span>
      <span className={used >= max ? 'flex-shrink-0 text-destructive' : 'flex-shrink-0 tabular-nums'}>
        {used}/{max}
      </span>
    </span>
  );
}
