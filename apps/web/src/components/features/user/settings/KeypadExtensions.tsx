'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Check, X } from 'lucide-react';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import {
  MAX_EXTENSIONS,
  applyExtensionChange,
  validateExtension,
  voicemailExtensionRows,
  type ExtensionMap,
  type ExtensionProblem,
  type VoicemailPromptCandidate,
} from 'shared/types/voicemail';
import { HelpText } from './primitives';

/**
 * The keypad menu — one code per prompt.
 *
 * This is the `ivr` registry item. The menu itself has been live in
 * apps/telephony all along (`ivr-service.ts` reads the owner's extension map,
 * says "For {title}, dial extension {digits}", gathers `#`-terminated input and
 * records against whichever prompt was dialed); what was missing on both
 * clients was any way to assign a code, so the map stayed empty and the menu
 * was never spoken.
 *
 * Saving is explicit rather than on-blur. Web could get away with blur — the
 * mobile port cannot, since scrolling and dismissing the keypad both blur the
 * field — and the two screens are kept as mirrors on purpose.
 */
export default function KeypadExtensions({
  prompts,
}: {
  prompts: readonly VoicemailPromptCandidate[];
}) {
  const authenticatedApi = useAuthenticatedApi();
  const [extensions, setExtensions] = useState<ExtensionMap>({});
  const [loading, setLoading] = useState(true);

  // `authenticatedApi` is referentially stable — see CallForwardingSetup's note.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await authenticatedApi.getData<{ extensions?: ExtensionMap }>(
          '/users/me/voicemail',
        );
        if (!cancelled) setExtensions(data.extensions ?? {});
      } catch {
        // Leave the map empty; every row then reads as "no code", which is the
        // same thing the editor shows a brand-new account.
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authenticatedApi]);

  /**
   * Rebuild with `applyExtensionChange` — the shared mirror of the server's
   * transaction — rather than merging. A merge would keep the prompt's OLD key
   * after a reassignment, showing one prompt answering to two codes.
   */
  const onSaved = useCallback((promptId: string, extension: string | null) => {
    setExtensions((current) => applyExtensionChange(current, promptId, extension));
  }, []);

  if (loading) return <p className="text-sm text-muted-foreground">Loading…</p>;

  const rows = voicemailExtensionRows(prompts, extensions);

  if (rows.length === 0) {
    return <HelpText>Publish a prompt and you can give it a keypad code here.</HelpText>;
  }

  return (
    <div className="space-y-4">
      {rows.map((row) => (
        <ExtensionRow
          key={row.prompt.id}
          prompt={row.prompt}
          extension={row.extension}
          extensions={extensions}
          onSaved={onSaved}
        />
      ))}

      <HelpText>
        {rows.length === 1
          ? 'Callers hear the menu once you have more than one prompt to choose between — with a single prompt they simply reach it.'
          : `Callers hear each prompt's code read out, and dial it followed by #. Up to ${MAX_EXTENSIONS} codes.`}
      </HelpText>
    </div>
  );
}

function ExtensionRow({
  prompt,
  extension,
  extensions,
  onSaved,
}: {
  prompt: VoicemailPromptCandidate;
  extension: string | null;
  extensions: ExtensionMap;
  onSaved: (promptId: string, extension: string | null) => void;
}) {
  const authenticatedApi = useAuthenticatedApi();
  const [draft, setDraft] = useState(extension ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Re-seed only when the SERVER's value moves under us (a reassignment that
  // stole this row's code) — not on every render, which would stomp typing.
  const [lastServerValue, setLastServerValue] = useState(extension);
  if (extension !== lastServerValue) {
    setLastServerValue(extension);
    setDraft(extension ?? '');
  }

  const trimmed = draft.trim();
  const isDirty = trimmed !== (extension ?? '');
  const problem = trimmed === '' ? null : validateExtension(trimmed, prompt.id, extensions);
  const canSave = isDirty && trimmed !== '' && problem == null && !saving;

  async function save(next: string | null) {
    setSaving(true);
    setError(null);
    try {
      const data = await authenticatedApi.putData<{ promptId: string; extension: string | null }>(
        '/users/me/voicemail/extension',
        { promptId: prompt.id, extension: next },
      );
      onSaved(data.promptId, data.extension);
      setDraft(data.extension ?? '');
    } catch (err) {
      // Prefer the server's message — a 409 names the conflict.
      setError(err instanceof Error && err.message ? err.message : 'Could not save that code.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-foreground">{prompt.title}</p>
          {prompt.status === 'archived' && (
            <p className="text-xs text-muted-foreground">Archived</p>
          )}
        </div>

        <Input
          aria-label={`Keypad code for ${prompt.title}`}
          className="w-24"
          value={draft}
          // Digits only at the keystroke, so the field cannot hold something
          // undialable.
          onChange={(e) => setDraft(e.target.value.replace(/\D/g, '').slice(0, 6))}
          placeholder="None"
          inputMode="numeric"
        />
      </div>

      {problem && <p className="text-xs text-destructive">{problemText(problem)}</p>}
      {error && !problem && <p className="text-xs text-destructive">{error}</p>}

      {(isDirty || extension) && (
        <div className="flex gap-2">
          {isDirty && trimmed !== '' && (
            <Button size="sm" onClick={() => void save(trimmed)} disabled={!canSave}>
              <Check className="mr-1 h-3.5 w-3.5" />
              Save
            </Button>
          )}
          {extension && (
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              onClick={() => void save(null)}
              disabled={saving}
            >
              <X className="mr-1 h-3.5 w-3.5" />
              Remove
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function problemText(problem: ExtensionProblem): string {
  switch (problem) {
    case 'invalid-format':
      return 'Use 1–6 digits.';
    case 'taken':
      return 'Another prompt already answers to that code.';
    case 'too-many':
      return `You can have at most ${MAX_EXTENSIONS} codes.`;
  }
}
