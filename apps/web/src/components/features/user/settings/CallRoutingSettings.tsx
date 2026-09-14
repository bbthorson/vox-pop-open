'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { getSettingsItem } from 'shared/types/settings';
import type { ExtensionMap, VoicemailPromptCandidate } from 'shared/types/voicemail';
import CallForwardingSetup from '../CallForwardingSetup';
import KeypadExtensions from './KeypadExtensions';
import VoicemailPromptPicker from './VoicemailPromptPicker';
import { SettingsGroup } from './primitives';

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
 *
 * ## One read of `/users/me/voicemail`, here
 *
 * The greeting picker and the keypad editor are two views of one resource —
 * `{ defaultPromptId, extensions }` — and each used to fetch it for itself on
 * mount. That was two requests for the same bytes on every visit, and two
 * "Loading…" strings stacking inside one card. The read lives here now and the
 * halves are passed down; each still owns its own *write*, because a write
 * needs to update only the half it touched.
 */
export default function CallRoutingSettings({
  handle,
  prompts,
}: {
  handle: string | null;
  /** The viewer's own prompts, fetched server-side — see VoicemailPromptPicker. */
  prompts: readonly VoicemailPromptCandidate[];
}) {
  const authenticatedApi = useAuthenticatedApi();

  const [defaultPromptId, setDefaultPromptId] = useState<string | null>(null);
  const [extensions, setExtensions] = useState<ExtensionMap>({});
  const [loading, setLoading] = useState(true);

  // Fetch exactly once. `authenticatedApi` is referentially stable in the app,
  // but the ref guard is what makes that a property of this component rather
  // than an assumption about a hook two packages away — the same guard, for the
  // same reason, as `ChannelsOverview`. Without it a re-created adapter re-runs
  // the effect, which is precisely the duplicate read this component exists to
  // remove.
  const didFetch = useRef(false);

  useEffect(() => {
    if (didFetch.current) return;
    didFetch.current = true;
    let cancelled = false;
    (async () => {
      try {
        const data = await authenticatedApi.getData<{
          defaultPromptId?: string | null;
          extensions?: ExtensionMap;
        }>('/users/me/voicemail');
        if (cancelled) return;
        setDefaultPromptId(data.defaultPromptId ?? null);
        setExtensions(data.extensions ?? {});
      } catch {
        // A failed read means "we can't confirm a pin", and the fallback the
        // readout then describes is what telephony does anyway — so this is not
        // an error state, just an unconfigured-looking one. The keypad editor
        // reads the same way: every row shows "no code", which is what a brand
        // new account sees.
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authenticatedApi]);

  const voicemailItem = getSettingsItem('calls', 'voicemail-prompt');
  const ivrItem = getSettingsItem('calls', 'ivr');
  const forwardingItem = getSettingsItem('calls', 'call-forwarding');
  const sipItem = getSettingsItem('calls', 'sip');

  return (
    <div className="space-y-6">
      <SettingsGroup id="voicemail-prompt" title={voicemailItem.label} description={voicemailItem.blurb}>
        <VoicemailPromptPicker
          prompts={prompts}
          defaultPromptId={defaultPromptId}
          loading={loading}
          onChanged={setDefaultPromptId}
        />
      </SettingsGroup>

      <SettingsGroup id="keypad-menu" title={ivrItem.label} description={ivrItem.blurb}>
        <KeypadExtensions
          prompts={prompts}
          extensions={extensions}
          loading={loading}
          onChanged={setExtensions}
        />
      </SettingsGroup>

      <SettingsGroup
        id="channel-phone"
        title={forwardingItem.label}
        description="Forward missed personal calls to your Vox Pop inbox. Private routing only — your phone number is not exposed publicly."
      >
        <CallForwardingSetup />
      </SettingsGroup>

      <SettingsGroup
        id="channel-sip"
        title={sipItem.label}
        description="Use this in a VoIP softphone to receive calls to your Vox Pop inbox."
      >
        <code className="block w-full select-all rounded border bg-background p-2 font-mono text-xs">
          sip:{handle || 'username'}@{APP_CONFIG.DOMAIN}
        </code>
      </SettingsGroup>

      {/*
        There is deliberately no "On the roadmap" group here.

        This screen used to carry one, copied from `CallRoutingScreen` on mobile
        and computed the same way — `settingsItemsFor(section, 'web')` filtered
        to `comingSoon`. On web that is always empty and always has been: the
        only `comingSoon` descriptor is `screening`, whose `platforms` is
        `['mobile']`, so the platform filter dropped it before the roadmap
        filter ever saw it. The block rendered on mobile and was dead markup
        here.

        If a web-facing capability is ever registered unbuilt, bring the block
        back from `CallRoutingScreen` — the keypad menu above is what one looked
        like before it shipped.
      */}
    </div>
  );
}
