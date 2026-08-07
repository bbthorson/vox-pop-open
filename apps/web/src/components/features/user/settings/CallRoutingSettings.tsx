'use client';

import React from 'react';
import { CheckCircle } from 'lucide-react';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import { getSettingsSection, settingsItemsFor } from 'shared/types/settings';
import CallForwardingSetup from '../CallForwardingSetup';
import ChannelsOverview from '../ChannelsOverview';
import { ComingSoon, HelpText, SettingsGroup, SettingsRow, SETTINGS_ICONS } from './primitives';

/**
 * Call routing — the telephony inbound channel, at `/settings/calls`.
 *
 * Nothing on this screen appears on the public profile, which is the line the
 * old single-page settings kept having to restate in every group description.
 * Splitting the screens states it once, in the section blurb.
 *
 * SIP lived behind a "Advanced —" disclosure before. It's just a copyable
 * address, and on a screen holding three things instead of sixteen there is no
 * density left to protect, so the toggle is gone.
 */
export default function CallRoutingSettings({ handle }: { handle: string | null }) {
  const section = getSettingsSection('calls');
  const items = settingsItemsFor(section, 'web');

  // Roadmap rows come straight from the shared registry, so an unbuilt
  // capability shows up on web and mobile with the same wording and never has
  // to be hand-listed twice.
  const comingSoon = items.filter((i) => i.comingSoon);

  return (
    <div className="space-y-6">
      {/* Read-only status strip over GET /users/me/channels. Its "Configure ›"
          links anchor to the `SettingsGroup` ids below. */}
      <ChannelsOverview />

      <SettingsGroup
        id="voicemail-prompt"
        title="Voicemail prompt"
        description="What callers respond to when they reach your inbox by phone."
      >
        {/* The default needs no configuring: the telephony service resolves the
            creator's latest prompt at call time, so there is no stored binding
            and no write path here. See specs/channels.md § Settings IA. */}
        <div className="flex items-start gap-3 rounded-lg border border-border bg-muted/30 p-3">
          <CheckCircle className="mt-0.5 h-4 w-4 flex-shrink-0 text-success" />
          <div>
            <p className="text-sm text-foreground">Callers respond to your latest prompt</p>
            <HelpText>Automatically uses whichever prompt you published most recently — no setup needed.</HelpText>
          </div>
        </div>
      </SettingsGroup>

      <SettingsGroup
        id="channel-phone"
        title="Call forwarding"
        description="Forward missed personal calls to your Vox Pop inbox. Private routing only — your phone number is not exposed publicly."
      >
        <CallForwardingSetup />
      </SettingsGroup>

      <SettingsGroup
        id="channel-sip"
        title="SIP address"
        description="Use this in a VoIP softphone to receive calls to your Vox Pop inbox."
      >
        <code className="block w-full select-all rounded border bg-background p-2 font-mono text-xs">
          sip:{handle || 'username'}@{APP_CONFIG.DOMAIN}
        </code>
      </SettingsGroup>

      {comingSoon.length > 0 && (
        <SettingsGroup title="On the roadmap" description="Registered but not built yet.">
          {comingSoon.map((item) => {
            const Icon = SETTINGS_ICONS[item.icon];
            return (
              <SettingsRow
                key={item.id}
                icon={Icon}
                label={item.label}
                blurb={item.blurb}
                right={<ComingSoon />}
                muted
              />
            );
          })}
        </SettingsGroup>
      )}
    </div>
  );
}
