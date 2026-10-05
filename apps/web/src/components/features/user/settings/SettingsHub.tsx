'use client';

import React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, ChevronRight, Lock, LogOut } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthAdapter } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { Button } from '@vox-pop/ui/components/ui/button';
import { settingsSectionsFor, type SettingsSectionId } from 'shared/types/settings';
import ChannelsOverview from '../ChannelsOverview';
import { SETTINGS_ICONS, SettingsPageHeading } from './primitives';

/**
 * The settings hub — a list of section rows, one tap from anywhere, plus
 * sign-out.
 *
 * This replaces the single stacked scroll that held every group at once. The
 * shape is lifted straight from `apps/mobile/app/settings.tsx`, which was
 * already a rows-list hub; converging on it means one IA across both apps
 * rather than two that happen to cover the same features. Rows, order, labels,
 * and blurbs all come from `SETTINGS_SECTIONS`, so adding a section is a
 * one-line change in `packages/shared` that both apps pick up.
 *
 * The inbound-channels strip leads. It used to sit inside `/settings/calls`,
 * where two of its three rows (web capture, Bluesky replies) had nothing to do
 * with call routing; "where can replies reach me right now?" is an account-level
 * question and belongs on the account-level screen. Its Configure links are
 * full paths, so they still land on the right section page from up here.
 */

/**
 * A short status line rendered under a row's blurb when the section needs
 * attention. Only surfaces things the user must act on — an always-present
 * status line per row would just re-create the density this redesign removes.
 */
type SectionAlert = { message: string } | null;

export default function SettingsHub({
  handle,
  organizationCount,
  organizationsUnlocked,
}: {
  handle: string | null;
  organizationCount: number;
  /** Creator Pro, or already in an org — see `organizationsUnlocked()`. */
  organizationsUnlocked: boolean;
}) {
  const authAdapter = useAuthAdapter();
  const router = useRouter();
  // Call routing is the phone channel's own settings (the phone row above links
  // to it), so it is not repeated as a second row here. Its page still exists.
  const sections = settingsSectionsFor('web').filter((s) => s.id !== 'calls');

  const alerts: Partial<Record<SettingsSectionId, SectionAlert>> = {
    // The only genuinely blocking state on this surface: without a handle there
    // is no public page to send anyone to.
    profile: handle ? null : { message: 'Set a handle to publish your profile' },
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
      <SettingsPageHeading title="Settings" description="Manage your profile and preferences." />

      <ChannelsOverview />

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-foreground">Settings</h2>
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card/50">
        {sections.map((section) => {
          const Icon = SETTINGS_ICONS[section.icon];
          const alert = alerts[section.id];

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
                {alert && (
                  <p className="mt-1 inline-flex items-center gap-1 text-xs text-warning">
                    <AlertCircle className="h-3 w-3 flex-shrink-0" />
                    {alert.message}
                  </p>
                )}
                {section.id === 'organizations' && organizationCount > 0 && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {organizationCount} {organizationCount === 1 ? 'organization' : 'organizations'}
                  </p>
                )}
                {/* Listed for everyone, so say up front when it's a paid page
                    rather than letting the tap find out. */}
                {section.id === 'organizations' && !organizationsUnlocked && (
                  <p className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                    <Lock className="h-3 w-3 flex-shrink-0" aria-hidden />
                    Creator Pro
                  </p>
                )}
              </div>
              <ChevronRight className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
            </Link>
          );
        })}
        </div>
      </section>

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
