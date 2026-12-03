'use client';

import React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, ChevronRight, ExternalLink, Lock, LogOut } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthAdapter } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { Button } from '@vox-pop/ui/components/ui/button';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { settingsSectionsFor, type SettingsSectionId } from 'shared/types/settings';
import { SETTINGS_ICONS, SettingsPageHeading } from './primitives';

/**
 * The settings hub — a list of section rows, one tap from anywhere, plus
 * sign-out.
 *
 * The shape is lifted straight from `apps/mobile/app/settings.tsx`, which was
 * already a rows-list hub; converging on it means one IA across both apps.
 * Rows, order, labels, and blurbs all come from `SETTINGS_SECTIONS`, so adding a
 * section is a one-line change in `packages/shared` that both apps pick up.
 *
 * Every section is a row here, Call routing included. It used to be reachable
 * only through a "Configure" link on an inbound-channels strip above the rows,
 * and that strip rendered nothing while loading or when its own request failed,
 * which left Call routing with no way in. With SIP not provisioned, the strip
 * said "web capture is always on" and "phone", which a row and its status line
 * say just as well.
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
  isCreatorPro,
  organizationCount,
}: {
  handle: string | null;
  /** Whether the viewer is on Creator Pro — call forwarding is paid. */
  isCreatorPro: boolean;
  organizationCount: number;
}) {
  const authAdapter = useAuthAdapter();
  const router = useRouter();
  const sections = settingsSectionsFor('web').filter((s) => s.id !== 'organizations' || organizationCount > 0);

  const notes: Partial<Record<SettingsSectionId, SectionNote>> = {
    // The only genuinely blocking state on this surface: without a handle there
    // is no public page to send anyone to.
    profile: handle ? undefined : { message: 'Set a handle to publish your profile', kind: 'alert' },
    // Say up front that calls are a paid feature rather than letting the tap
    // find out. Forwarding is the only way a call reaches the inbox, so without
    // it the greeting and keypad settings inside have nothing to act on.
    calls: isCreatorPro ? undefined : { message: 'Creator Pro', kind: 'locked' },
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
      <SettingsPageHeading title="Settings" description="Your profile, how calls reach you, and your account." />

      {handle && (
        <a
          href={`${APP_CONFIG.PUBLIC_BASE_URL}/@${encodeURIComponent(handle)}`}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="settings-public-profile-link"
          className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card/50 px-4 py-3 text-sm transition-colors hover:bg-accent/10"
        >
          <div className="min-w-0">
            <p className="font-medium text-foreground">View your public page</p>
            <p className="truncate font-mono text-xs text-muted-foreground">@{handle}</p>
          </div>
          <ExternalLink className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
        </a>
      )}

      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card/50">
        {sections.map((section) => {
          const Icon = SETTINGS_ICONS[section.icon];
          const note = notes[section.id];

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
