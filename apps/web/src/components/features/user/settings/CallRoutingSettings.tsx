'use client';

import React, { useEffect, useState } from 'react';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { getSettingsItem } from 'shared/types/settings';
import type { ExtensionMap, VoicemailPromptCandidate } from 'shared/types/voicemail';
import CallForwardingSetup from '../CallForwardingSetup';
import KeypadExtensions from './KeypadExtensions';
import VoicemailPromptPicker from './VoicemailPromptPicker';
import { SettingsGroup } from './primitives';

/**
 * Phone & voicemail (the `calls` section, formerly "Call routing") — the
 * telephony inbound channel, at `/settings/calls`.
 *
 * Ordered the way a call arrives: forwarding first, because it is the only way
 * a call reaches the inbox, then what the caller hears (the greeting) and what
 * they can dial (the keypad menu). Forwarding is Creator Pro, so for a free
 * account its upsell is the first thing on the page; the greeting and keypad
 * stay editable below it, with a line saying they wait on forwarding, because
 * an account that lapsed still has a saved menu worth seeing.
 *
 * There is no SIP address here any more. Web printed `sip:handle@domain` to
 * every user, but no account has a provisioned SIP endpoint, so it was an
 * address nobody could dial (`telephony.sip` in docs/features.yaml is the plan).
 *
 * ## One read of `/users/me/voicemail`, here
 *
 * The greeting picker and the keypad editor are two views of one resource —
 * `{ defaultPromptId, extensions }`. The read lives here and the halves are
 * passed down; each still owns its own *write*, because a write needs to update
 * only the half it touched.
 */
export default function CallRoutingSettings({
  isCreatorPro,
  prompts,
}: {
  /** From the server-rendered profile. Copy, not a gate — telephony enforces. */
  isCreatorPro: boolean;
  /** The viewer's own prompts, fetched server-side — see VoicemailPromptPicker. */
  prompts: readonly VoicemailPromptCandidate[];
}) {
  const authenticatedApi = useAuthenticatedApi();

  const [defaultPromptId, setDefaultPromptId] = useState<string | null>(null);
  const [extensions, setExtensions] = useState<ExtensionMap>({});
  const [loading, setLoading] = useState(true);

  // `cancelled` alone, no fetch-once ref. A ref guard here, together with the
  // cleanup, dropped the response under React's dev double-invoke: run one set
  // the ref and fetched, its cleanup cancelled that fetch, and run two bailed on
  // the ref — so the panel sat on "Loading…" forever in development.
  // `authenticatedApi` is referentially stable (see `CallForwardingSetup`), so
  // the effect runs once per mount in production.
  useEffect(() => {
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

  return (
    <div className="space-y-6">
      <SettingsGroup
        id="call-forwarding"
        title={forwardingItem.label}
        description="Forward missed personal calls to your Vox Pop inbox. Private routing only — your phone number is not exposed publicly."
      >
        <CallForwardingSetup />
      </SettingsGroup>

      {!isCreatorPro && (
        <p className="text-xs text-muted-foreground" data-testid="call-routing-waits-on-forwarding">
          The greeting and keypad menu below are saved now, and callers hear them once call forwarding is set up.
        </p>
      )}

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
    </div>
  );
}
