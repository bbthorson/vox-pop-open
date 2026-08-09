'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle } from 'lucide-react';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@vox-pop/ui/components/ui/select';
import {
  resolveVoicemailTarget,
  voicemailPromptChoices,
  type VoicemailPromptCandidate,
} from 'shared/types/voicemail';
import { Field, HelpText } from './primitives';

/**
 * The voicemail greeting: what callers reach, and the control that changes it.
 *
 * This screen used to hard-code "Callers respond to your latest prompt", which
 * was true only while nothing could be pinned. `voicemail-pick-prompt` coming
 * off `comingSoon` makes that sentence a claim the UI can no longer back — a
 * pin set from the phone would leave web confidently describing the wrong
 * greeting — so the readout is now derived from the routing the server actually
 * holds, via the same `resolveVoicemailTarget` apps/mobile renders.
 *
 * Data comes from two directions on purpose. The prompt list is fetched
 * server-side and passed in: the page is already an RSC doing a `requireProfile`
 * round-trip, and a prompt list is exactly the sort of thing that should not
 * cost a second client-side waterfall. The routing is fetched here because it
 * is also *written* here, and a server-fetched value would need a router
 * refresh to reflect a change the component already knows about.
 *
 * Transport follows `CallForwardingSetup` — `useAuthenticatedApi` plus local
 * state — rather than React Query. Same folder, same pattern, and this is one
 * read and one write with no polling or cross-component cache to keep honest.
 */

interface Routing {
  defaultPromptId: string | null;
}

/** The picker's "no pin" option; a prompt id is `min(1)` server-side. */
const FOLLOW_LATEST = 'follow-latest';

export default function VoicemailPromptPicker({
  prompts,
}: {
  prompts: readonly VoicemailPromptCandidate[];
}) {
  const authenticatedApi = useAuthenticatedApi();
  const [routing, setRouting] = useState<Routing | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // `authenticatedApi` is referentially stable — see the note in
  // CallForwardingSetup on why it is listed as a dep anyway.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await authenticatedApi.getData<Routing>('/users/me/voicemail');
        if (!cancelled) setRouting({ defaultPromptId: data.defaultPromptId ?? null });
      } catch {
        // A failed read means "we can't confirm a pin", and the fallback the
        // readout then describes is what telephony does anyway — so this is
        // not an error state, just an unpinned-looking one.
        if (!cancelled) setRouting(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authenticatedApi]);

  const onChange = useCallback(
    async (value: string) => {
      const promptId = value === FOLLOW_LATEST ? null : value;
      setSaving(true);
      setError(null);
      try {
        const data = await authenticatedApi.putData<Routing>('/users/me/voicemail/default', {
          promptId,
        });
        setRouting({ defaultPromptId: data.defaultPromptId ?? null });
      } catch (err) {
        // Prefer the server's message — a 403/404 says something specific.
        setError(err instanceof Error && err.message ? err.message : 'Could not change your greeting.');
      } finally {
        setSaving(false);
      }
    },
    [authenticatedApi],
  );

  if (loading) {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }

  const defaultPromptId = routing?.defaultPromptId ?? null;
  const target = resolveVoicemailTarget(routing, prompts);
  const choices = voicemailPromptChoices(prompts, defaultPromptId);

  return (
    <div className="space-y-3">
      <TargetCard target={target} />

      {/* Nothing to pin yet — the picker would offer one inert option. */}
      {choices.length > 0 && (
        <Field label="Greeting" error={error ?? undefined}>
          <Select
            value={defaultPromptId ?? FOLLOW_LATEST}
            onValueChange={(value) => void onChange(value)}
            disabled={saving}
          >
            <SelectTrigger aria-label="Voicemail greeting prompt">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {/* Always offered, even with nothing to follow: it is the state
                  the account is already in, and hiding it would leave a picker
                  that can be moved off the default but never back onto it. */}
              <SelectItem value={FOLLOW_LATEST}>Follow my latest prompt</SelectItem>
              {choices.map((prompt) => (
                <SelectItem key={prompt.id} value={prompt.id}>
                  {prompt.status === 'archived' ? `${prompt.title} (archived)` : prompt.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <HelpText>
            {defaultPromptId
              ? 'Callers hear this prompt until you change it, even after you publish a newer one.'
              : 'Automatically uses whichever prompt you published most recently — no setup needed.'}
          </HelpText>
        </Field>
      )}
    </div>
  );
}

/** The readout. Mirrors apps/mobile's `TargetCard` case for case. */
function TargetCard({ target }: { target: ReturnType<typeof resolveVoicemailTarget> }) {
  if (target.kind === 'none') {
    return (
      <div className="flex items-start gap-3 rounded-lg border border-warning/20 bg-warning/10 p-3">
        <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0 text-warning" />
        <div>
          <p className="text-sm text-warning">No prompt to answer with yet</p>
          <p className="mt-1 text-xs text-warning">
            Publish a prompt and callers will hear it when they reach your inbox.
          </p>
        </div>
      </div>
    );
  }

  // A pin that no longer resolves is worth surfacing: the caller experience
  // silently changed under the user, and nothing else would tell them.
  const isStale = target.kind === 'stale-pin';

  return (
    <div
      className={
        isStale
          ? 'flex items-start gap-3 rounded-lg border border-warning/20 bg-warning/10 p-3'
          : 'flex items-start gap-3 rounded-lg border border-border bg-muted/30 p-3'
      }
    >
      {isStale ? (
        <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0 text-warning" />
      ) : (
        <CheckCircle className="mt-0.5 h-4 w-4 flex-shrink-0 text-success" />
      )}
      <div className="min-w-0">
        <p className="text-sm text-foreground">
          {target.kind === 'pinned'
            ? 'Callers respond to your pinned prompt'
            : isStale
              ? 'Your pinned prompt is gone — callers get your latest'
              : 'Callers respond to your latest prompt'}
        </p>
        <p className="mt-1 truncate text-xs text-muted-foreground">{target.prompt.title}</p>
      </div>
    </div>
  );
}
