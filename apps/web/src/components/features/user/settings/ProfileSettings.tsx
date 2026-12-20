'use client';

import React, { useEffect, useState, useRef } from 'react';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { useForm, useFieldArray, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { Camera, ExternalLink, Link as LinkIcon, Loader2, User, X } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { uploadAvatarViaBff } from '@vox-pop/bff-client/upload-avatar';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Textarea } from '@vox-pop/ui/components/ui/textarea';
import { CharacterCount } from '@vox-pop/ui/components/ui/field';
import { Notice } from '@vox-pop/ui/components/ui/notice';
import { atprotoName, type ProfileView } from 'shared/types/views';
import {
  AVATAR_MIME_TYPES,
  PROFILE_LIMITS,
  ProfileFormSchema,
  getSettingsItem,
  isAllowedAvatarType,
  type ProfileFormValues,
} from 'shared/types/settings';
import { ProfilePreview } from '../ProfilePreview';
import { HandleInput, useHandleAvailability } from '../HandleInput';
import { Field, HelpText, SettingsGroup, publicPageUrl } from './primitives';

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
  // What the account goes by when that is its atproto identity: the handle,
  // or the DID if the handle never verified. Then there is no handle to edit.
  const fixedHandle = atprotoName(initialData);

  const {
    register,
    handleSubmit,
    formState: { isSubmitting, errors },
    setValue,
    control,
  } = useForm<z.input<typeof ProfileFormSchema>, unknown, ProfileFormValues>({
    resolver: zodResolver(ProfileFormSchema),
    defaultValues: {
      // An account with an atproto handle goes by it and has no Vox Pop handle
      // to edit, so the field is left out of the form entirely (§ 7 of
      // specs/future/replier-atproto-identity.md).
      handle: fixedHandle ? undefined : initialData.handle || '',
      displayName: initialData.displayName || '',
      bio: initialData.bio || '',
      website: initialData.website || '',
      links: initialData.links || [],
    },
  });

  const { fields: linkFields, append: appendLink, remove: removeLink } = useFieldArray({
    control,
    name: 'links',
  });

  // Watch the fields the preview and counters show, so they re-render
  // per-keystroke. `useWatch` rather than `watch()`: the React Compiler can't
  // memoize around `watch()`, whose result changes without React knowing, so
  // it skipped this whole component. Naming the fields keeps each one typed as
  // its full value rather than a partial.
  const [handle, displayName, bio, website, links] = useWatch({
    control,
    name: ['handle', 'displayName', 'bio', 'website', 'links'],
  });

  const identityItem = getSettingsItem('profile', 'identity');
  const linksItem = getSettingsItem('profile', 'links');

  const handleStatus = useHandleAvailability(fixedHandle ? '' : (handle ?? ''), initialData.handle);

  // Avatar state.
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      if (avatarPreview) URL.revokeObjectURL(avatarPreview);
    };
  }, [avatarPreview]);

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
        // client never names the storage path.
        newAvatarUrl = await uploadAvatarViaBff(avatarFile, authenticatedApi.raw);
      }

      await authenticatedApi.patchData('/users/me', {
        ...(data.handle !== undefined && { handle: data.handle }),
        displayName: data.displayName,
        bio: data.bio,
        website: data.website || '',
        links: data.links,
        ...(newAvatarUrl && { avatarUrl: newAvatarUrl }),
      });

      // The way to check a change is to look at it, so the confirmation offers
      // the live page. `data.handle` is the handle just saved, which is the one
      // the page now answers on; an atproto handle never changes here.
      const savedHandle = data.handle ?? initialData.handle;
      toast.success('Profile updated!', {
        action: savedHandle
          ? {
              label: 'View',
              onClick: () => window.open(publicPageUrl(savedHandle), '_blank', 'noopener,noreferrer'),
            }
          : undefined,
      });
      setAvatarFile(null);
      setAvatarPreview(null);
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
        <Notice tone="warning" title="Set your handle">
          You haven&apos;t set a unique handle yet. Choose one below to create your public profile.
        </Notice>
      )}

      {/* The preview leads, because on this screen it is a complete rendering of
          the form's output — every control below feeds it. The link beside it
          opens the live page, which shows what is SAVED: it reads
          `initialData.handle`, not the field being edited, so it never points
          at a handle that does not exist yet. */}
      {initialData.handle && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">Preview updates as you type.</p>
          <a
            href={publicPageUrl(initialData.handle)}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="profile-view-public-page"
            className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-foreground underline-offset-4 hover:underline"
          >
            View your live page
            <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        </div>
      )}
      <ProfilePreview
        handle={fixedHandle ?? handle ?? ''}
        displayName={displayName}
        bio={bio}
        avatarUrl={initialData.avatarUrl}
        avatarFile={avatarFile}
        website={website}
        links={links}
        bluesky={initialData.bluesky}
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
                className="group relative shrink-0 rounded-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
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
              {/* A labelled button beside the avatar. "Click the avatar to
                  upload" was the only cue before, and a hover overlay is no cue
                  at all on a phone. */}
              <div className="space-y-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  data-testid="settings-avatar-upload-button"
                >
                  {displayAvatar ? 'Change photo' : 'Upload photo'}
                </Button>
                <HelpText>JPG, PNG, WebP or GIF, up to 5MB. Visible to everyone.</HelpText>
              </div>
            </div>
          </Field>

          <Field
            label="Display name"
            htmlFor="settings-display-name"
            help={
              <CharacterCount
                value={displayName}
                max={PROFILE_LIMITS.displayNameMaxLength}
                help="Shown at the top of your public page. Falls back to your @handle when empty."
              />
            }
            error={errors.displayName?.message}
          >
            <Input
              id="settings-display-name"
              {...register('displayName')}
              data-testid="settings-displayname-input"
              className="bg-background"
              placeholder="Your name"
              aria-invalid={!!errors.displayName || undefined}
            />
          </Field>

          {fixedHandle ? (
            <Field
              label="Handle"
              help="Your handle is the atproto account you sign in with. Change it where that account lives and your Vox Pop links follow; old links keep working."
            >
              <p className="font-mono text-sm text-foreground" data-testid="settings-handle-atproto">
                @{fixedHandle}
              </p>
            </Field>
          ) : (
            <Field label="Handle" htmlFor="settings-handle">
              <HandleInput
                id="settings-handle"
                handle={handle ?? ''}
                status={handleStatus}
                error={errors.handle?.message}
                onHandleChange={(next) => setValue('handle', next)}
                inputProps={{
                  ...register('handle'),
                  className: 'bg-background',
                  placeholder: 'username',
                }}
                testId="settings-handle-input"
              />
            </Field>
          )}
        </SettingsGroup>

        <SettingsGroup title={linksItem.label} description={linksItem.blurb}>
          <Field
            label="Bio"
            htmlFor="settings-bio"
            help={
              <CharacterCount
                value={bio}
                max={PROFILE_LIMITS.bioMaxLength}
                help="Sits under your name on your public page."
              />
            }
            error={errors.bio?.message}
          >
            <Textarea
              id="settings-bio"
              {...register('bio')}
              placeholder="A short blurb introducing yourself…"
              data-testid="settings-bio-input"
              className="resize-none bg-background text-sm"
              rows={3}
              aria-invalid={!!errors.bio || undefined}
            />
          </Field>

          <Field
            label="Website"
            htmlFor="settings-website"
            help="Optional. Surfaced as a link under your bio."
            error={errors.website?.message}
          >
            <Input
              id="settings-website"
              {...register('website')}
              type="url"
              placeholder="https://example.com"
              data-testid="settings-website-input"
              className="bg-background"
              aria-invalid={!!errors.website || undefined}
            />
          </Field>

          <Field
            label="Links"
            help={`Up to ${PROFILE_LIMITS.maxLinks} labelled links (e.g. “Podcast”, “YouTube”).`}
            error={errors.links?.root?.message}
          >
            <div className="space-y-2">
              {linkFields.map((field, index) => {
                const rowError = errors.links?.[index]?.label?.message || errors.links?.[index]?.url?.message;
                return (
                  <div key={field.id} className="space-y-1">
                    <div className="flex items-start gap-2">
                      <Input
                        {...register(`links.${index}.label`)}
                        aria-label={`Link ${index + 1} label`}
                        aria-invalid={!!errors.links?.[index]?.label || undefined}
                        placeholder="Label"
                        className="max-w-[140px] shrink-0 bg-background"
                      />
                      <Input
                        {...register(`links.${index}.url`)}
                        type="url"
                        aria-label={`Link ${index + 1} URL`}
                        aria-invalid={!!errors.links?.[index]?.url || undefined}
                        placeholder="https://…"
                        className="flex-1 bg-background"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => removeLink(index)}
                        aria-label={`Remove link ${index + 1}`}
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </div>
                    {rowError && (
                      <p role="alert" className="text-xs text-destructive">
                        {rowError}
                      </p>
                    )}
                  </div>
                );
              })}
              {linkFields.length < PROFILE_LIMITS.maxLinks && (
                <Button type="button" variant="outline" size="sm" onClick={() => appendLink({ label: '', url: '' })}>
                  <LinkIcon className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  Add link
                </Button>
              )}
            </div>
          </Field>

          {/* The atproto account you sign in with is always on your public
              profile (since 2026-12-20); this says so rather than offering a
              switch. */}
          {blueskyHandle && (
            <div className="border-t border-border pt-4" data-testid="settings-atproto-identity">
              <p className="text-sm font-medium text-foreground">Your atproto account</p>
              <HelpText>
                <span className="font-mono">@{blueskyHandle}</span>, the account you sign in with, appears under your
                bio with a link to it.
              </HelpText>
            </div>
          )}
        </SettingsGroup>

        <Button
          type="submit"
          isLoading={isSubmitting}
          disabled={handleStatus === 'taken'}
          className="w-full"
          data-testid="settings-save-button"
        >
          {isSubmitting ? 'Saving...' : 'Save public profile'}
        </Button>
      </form>
    </div>
  );
}
