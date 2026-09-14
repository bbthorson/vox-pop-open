'use client';

import React from 'react';
import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import {
  Bell,
  Building2,
  Globe,
  Link as LinkIcon,
  Mail,
  PhoneForwarded,
  ShieldCheck,
  Trash2,
  User,
  Voicemail,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { SettingsIconKey } from 'shared/types/settings';

/**
 * Shared chrome for the settings section pages.
 *
 * These are the *web* renderings of the platform-agnostic descriptors in
 * `shared/types/settings`. `apps/mobile` keeps its own equivalents built on RN
 * primitives; the names and prop shapes are kept parallel on purpose so the two
 * files read as mirrors, but there is deliberately no shared component layer —
 * shadcn/DOM and NativeWind/RN have no honest common denominator short of
 * react-native-web, which is a much bigger bet than this page is worth.
 */

/**
 * Icon-key → component map. Exhaustive by type: adding a key to
 * `SettingsIconKeySchema` without adding it here is a compile error, which is
 * how the two platforms stay in sync on iconography.
 */
export const SETTINGS_ICONS: Record<SettingsIconKey, LucideIcon> = {
  user: User,
  'phone-forwarded': PhoneForwarded,
  'shield-check': ShieldCheck,
  voicemail: Voicemail,
  bell: Bell,
  building: Building2,
  globe: Globe,
  link: LinkIcon,
  mail: Mail,
  trash: Trash2,
};

/**
 * A titled block of related controls. Unchanged from the old single-page
 * settings, but now there are only ever two or three per screen instead of
 * three stacked groups holding sixteen controls between them.
 */
export function SettingsGroup({
  title,
  description,
  id,
  children,
}: {
  title: string;
  description?: string;
  /** Anchor target, so `ChannelsOverview`'s "Configure ›" links still land. */
  id?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="space-y-4 scroll-mt-4">
      <div>
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {description && <p className="text-xs text-muted-foreground mt-0.5">{description}</p>}
      </div>
      <div className="rounded-xl border border-border bg-card/50 p-5 space-y-4">{children}</div>
    </section>
  );
}

export function HelpText({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-muted-foreground mt-1">{children}</p>;
}

/*
 * There is no `ComingSoon` badge here, unlike mobile's `primitives.tsx`.
 *
 * Nothing on web can render one: the only `comingSoon: true` descriptor is
 * `screening`, and its `platforms` is `['mobile']`, so `settingsItemsFor(…,
 * 'web')` never returns an item this could mark. The badge and the roadmap
 * group that used it were dead markup copied across from the mobile screen.
 * Bring both back together if a web-facing capability is ever registered
 * unbuilt.
 */

/**
 * A labelled field wrapper. Pulls the label/help/error trio out of every single
 * control — that repetition was a good chunk of what made the old page dense.
 */
export function Field({
  label,
  help,
  error,
  children,
}: {
  label: string;
  help?: React.ReactNode;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="text-xs font-medium text-muted-foreground mb-1.5 block">{label}</label>
      {children}
      {help && <HelpText>{help}</HelpText>}
      {error && <p className="text-xs text-destructive mt-1">{error}</p>}
    </div>
  );
}

/**
 * One line of a settings screen: icon, label, blurb, and a right-hand
 * affordance. The same shape the hub rows use, so every row on the surface —
 * hub or section page — reads as a member of one list.
 */
export function SettingsRow({
  icon: Icon,
  label,
  blurb,
  right,
  muted = false,
}: {
  icon?: LucideIcon;
  label: React.ReactNode;
  blurb?: React.ReactNode;
  right?: React.ReactNode;
  /** Dim the row — used for unbuilt capabilities. */
  muted?: boolean;
}) {
  return (
    <div className={`flex items-start justify-between gap-3 ${muted ? 'opacity-60' : ''}`}>
      <div className="flex min-w-0 items-start gap-3">
        {Icon && <Icon className="mt-0.5 h-5 w-5 flex-shrink-0 text-muted-foreground" />}
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{label}</p>
          {blurb && <HelpText>{blurb}</HelpText>}
        </div>
      </div>
      {right && <div className="flex-shrink-0">{right}</div>}
    </div>
  );
}

/**
 * The one heading treatment for this surface — hub and section pages alike.
 *
 * It exists because they had two. The hub passed `title`/`description` to
 * `FocusCard`, which renders a centered `text-3xl md:text-4xl`, while the
 * section pages rendered their own left-aligned `text-2xl` here. One click
 * apart, the title changed size, weight of presence, and alignment, which made
 * a drill-down read as a jump to a different kind of page.
 *
 * Left-aligned won: these screens are lists and forms, and a centered display
 * heading over a left-aligned list of rows was the odder of the two.
 */
export function SettingsPageHeading({
  title,
  description,
  /** Rendered above the title when the page has somewhere to go "up" to. */
  backHref,
}: {
  title: string;
  description?: string;
  backHref?: string;
}) {
  return (
    <>
      {backHref && (
        <Link
          href={backHref}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
          data-testid="settings-back-link"
        >
          <ChevronLeft className="h-4 w-4" />
          Settings
        </Link>
      )}

      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
    </>
  );
}

/**
 * Header for a settings sub-page: a back link to the hub plus the section's
 * title and blurb, both read from the descriptor by the caller.
 *
 * The back link is the whole reason the hub exists — with three shallow screens
 * you always know where "up" goes, which the old single 900-line scroll could
 * never offer.
 */
export function SettingsSectionShell({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-6 animate-fade-in">
      <SettingsPageHeading title={title} description={description} backHref="/settings" />
      {children}
    </div>
  );
}
