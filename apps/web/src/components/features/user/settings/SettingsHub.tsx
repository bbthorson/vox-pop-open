'use client';

import React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, ChevronRight, ExternalLink, Lock, LogOut } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthAdapter } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { Avatar, AvatarFallback, AvatarImage } from '@vox-pop/ui/components/ui/avatar';
import { Button } from '@vox-pop/ui/components/ui/button';
import type { UserPlan } from 'shared/types/features';
import { settingsGroupsFor, settingsLock, type SettingsSectionId } from 'shared/types/settings';
import { SETTINGS_ICONS, SettingsPageHeading, publicPageUrl } from './primitives';

/**
 * The settings hub — an identity header, section rows in labelled groups, and
 * sign-out.
 *
 * The shape is lifted from `apps/mobile/app/settings.tsx`, and both render
 * `settingsGroupsFor()` from the shared registry: rows, groups, order, labels
 * and blurbs are decided once in `packages/shared`, for both apps.
 *
 * **Groups, not one flat list** (2026-12-04). The rows were not the same kind of
 * thing — what visitors see, one channel's configuration, this device's alerts,
 * and an "Account & security" that held whatever was left — so a new capability
 * had no row to join and either became another row or went into Account. Now it
 * joins a group: You, Calls & replies, Developers, Organizations.
 *
 * **The identity header** replaced a "View your public page" card that sat above
 * the rows as if it were a setting. It is who you are, with the way out to your
 * public page beside it.
 *
 * Every section is a row here, Call routing included. It used to be reachable
 * only through a "Configure" link on an inbound-channels strip, and that strip
 * rendered nothing while loading or when its own request failed, which left it
 * with no way in.
 *
 * Organizations is listed only to someone who belongs to one: the section is
 * a memberships list, and an empty one is not worth a row.
 */

/**
 * A short status line rendered under a row's blurb. Only for things the user
 * should know before tapping in — an always-present status line per row would
 * just re-create the density this layout removes.
 */
type SectionNote = { message: string; kind: 'alert' | 'locked' | 'info' };

export default function SettingsHub({
  handle,
  displayName,
  avatarUrl,
  plan,
  organizationCount,
}: {
  handle: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  /** The viewer's plan, for rows whose feature is paid (`settingsLock`). */
  plan: UserPlan;
  organizationCount: number;
}) {
  const authAdapter = useAuthAdapter();
  const router = useRouter();
  const groups = settingsGroupsFor('web')
    .map((group) => ({
      ...group,
      sections: group.sections.filter((s) => s.id !== 'organizations' || organizationCount > 0),
    }))
    .filter((group) => group.sections.length > 0);

  const notes: Partial<Record<SettingsSectionId, SectionNote>> = {
    // The only genuinely blocking state on this surface: without a handle there
    // is no public page to send anyone to.
    profile: handle ? undefined : { message: 'Set a handle to publish your profile', kind: 'alert' },
    organizations:
      organizationCount > 0
        ? {
            message: `${organizationCount} ${organizationCount === 1 ? 'organization' : 'organizations'}`,
            kind: 'info',
          }
        : undefined,
  };

  const handleLogout = async () => {
    try {
      const result = await authAdapter.signOut();
      if (!result.ok) {
        toast.error('Logout failed. Please try again.');
        return;
      }
      router.push('/');
    } catch (err) {
      console.error('Logout failed:', err);
      toast.error('Logout failed. Please try again.');
    }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <SettingsPageHeading title="Settings" />

      <IdentityHeader handle={handle} displayName={displayName} avatarUrl={avatarUrl} />

      {groups.map((group) => (
        <section key={group.id} aria-labelledby={`settings-group-${group.id}`} className="space-y-2">
          <h2
            id={`settings-group-${group.id}`}
            data-testid={`settings-group-${group.id}`}
            className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
          >
            {group.label}
          </h2>
          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card/50">
            {group.sections.map((section) => {
              const Icon = SETTINGS_ICONS[section.icon];
              // Say up front that a section's feature is paid rather than
              // letting the tap find out. Which sections, and the plan's name,
              // come from the registry's `feature` link (Phone & voicemail
              // today: forwarding is how a call reaches the inbox at all).
              const lock = settingsLock(section, plan);
              const note: SectionNote | undefined = lock
                ? { message: lock.label, kind: 'locked' }
                : notes[section.id];

              return (
                <Link
                  key={section.id}
                  href={`/settings/${section.segment}`}
                  data-testid={`settings-section-${section.id}`}
                  className="flex items-center gap-4 p-4 transition-colors hover:bg-accent/10"
                >
                  <Icon className="h-5 w-5 flex-shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground">{section.label}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{section.blurb}</p>
                    {note && <SectionNoteLine note={note} />}
                  </div>
                  <ChevronRight className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
                </Link>
              );
            })}
          </div>
        </section>
      ))}

      <Button
        onClick={handleLogout}
        variant="ghost"
        data-testid="settings-logout-button"
        className="w-full text-destructive hover:bg-destructive/10 hover:text-destructive"
      >
        <LogOut className="mr-2 h-4 w-4" />
        Log out
      </Button>
    </div>
  );
}

/**
 * Who you are, at the top of the hub: photo, name, handle, and the way out to
 * your public page. Without a handle there is no public page, so the link is
 * left off and the Public profile row's status line says what to do.
 */
function IdentityHeader({
  handle,
  displayName,
  avatarUrl,
}: {
  handle: string | null;
  displayName: string | null;
  avatarUrl: string | null;
}) {
  const name = displayName?.trim() || (handle ? `@${handle}` : 'Your account');
  const initial = (displayName?.trim() || handle || '?').charAt(0).toUpperCase();

  return (
    <div data-testid="settings-identity" className="flex items-center gap-3 px-1">
      <Avatar className="h-12 w-12 flex-shrink-0">
        {avatarUrl && <AvatarImage src={avatarUrl} alt="" />}
        <AvatarFallback className="bg-primary/10 text-base font-semibold text-primary">{initial}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold text-foreground">{name}</p>
        {handle && displayName?.trim() && (
          <p className="truncate font-mono text-xs text-muted-foreground">@{handle}</p>
        )}
      </div>
      {handle && (
        <a
          href={publicPageUrl(handle)}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="settings-public-profile-link"
          className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent/10"
        >
          Public page
          <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      )}
    </div>
  );
}

function SectionNoteLine({ note }: { note: SectionNote }) {
  switch (note.kind) {
    case 'alert':
      return (
        <p className="mt-1 inline-flex items-center gap-1 text-xs text-warning">
          <AlertCircle className="h-3 w-3 flex-shrink-0" />
          {note.message}
        </p>
      );
    case 'locked':
      return (
        <p className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
          <Lock className="h-3 w-3 flex-shrink-0" aria-hidden />
          {note.message}
        </p>
      );
    case 'info':
      return <p className="mt-0.5 text-xs text-muted-foreground">{note.message}</p>;
  }
}
