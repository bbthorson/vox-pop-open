'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Copy, KeyRound } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@vox-pop/ui/components/ui/dialog';
import type { SettingsItemDescriptor } from 'shared/types/settings';
import { HelpText, SettingsRow } from './primitives';

/** `GET /api/v1/users/me/api-keys` item. Dates are ISO strings on the wire. */
export interface ApiKeyView {
  id: string;
  name: string;
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

const API_KEYS_PATH = '/users/me/api-keys';

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * API keys — the `api-keys` item in Developers (`/settings/developers`).
 *
 * A key lets a creator's own script call the bulk export
 * (`GET /api/v1/exports/replies`): the script swaps it at
 * `POST /api/v1/auth/token` for a 15-minute token that only the export accepts.
 *
 * The secret is shown once, right after creation, because only its hash is
 * stored. Everything after that is the name, the last four characters, and
 * when it was last used, which is what a creator needs to spot a key they
 * forgot about and revoke it.
 */
export default function ApiKeysPanel({ item }: { item: SettingsItemDescriptor }) {
  const authenticatedApi = useAuthenticatedApi();
  const [keys, setKeys] = useState<ApiKeyView[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [revealed, setRevealed] = useState<{ name: string; key: string } | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<ApiKeyView | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);

  const fetchKeys = useCallback(
    async () => (await authenticatedApi.getData<{ items: ApiKeyView[] }>(API_KEYS_PATH)).items,
    [authenticatedApi],
  );

  // Re-read after a create or revoke.
  const load = useCallback(async () => {
    try {
      setKeys(await fetchKeys());
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [fetchKeys]);

  // The first read. State is set only from the promise's callbacks, never in
  // the effect body, and not at all once the panel has gone.
  useEffect(() => {
    let live = true;
    fetchKeys().then(
      (items) => {
        if (!live) return;
        setKeys(items);
        setLoadError(false);
      },
      () => {
        if (live) setLoadError(true);
      },
    );
    return () => {
      live = false;
    };
  }, [fetchKeys]);

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setCreating(true);
    try {
      const created = await authenticatedApi.postData<ApiKeyView & { key: string }>(API_KEYS_PATH, { name: trimmed });
      setRevealed({ name: created.name, key: created.key });
      setName('');
      await load();
    } catch (err) {
      toast.error((err as Error).message || 'Couldn’t create the key.');
    } finally {
      setCreating(false);
    }
  };

  const confirmRevoke = async () => {
    if (!pendingRevoke) return;
    const key = pendingRevoke;
    setRevoking(key.id);
    try {
      await authenticatedApi.deleteData(`${API_KEYS_PATH}/${encodeURIComponent(key.id)}`);
      toast.success('Key revoked.');
      setPendingRevoke(null);
      await load();
    } catch (err) {
      toast.error((err as Error).message || 'Couldn’t revoke the key.');
    } finally {
      setRevoking(null);
    }
  };

  const copy = async (key: string) => {
    try {
      await navigator.clipboard.writeText(key);
      toast.success('Copied.');
    } catch {
      toast.error('Couldn’t copy. Select the key and copy it by hand.');
    }
  };

  return (
    <div className="space-y-4">
      <SettingsRow icon={KeyRound} label={item.label} blurb={item.blurb} />

      {revealed && (
        <div className="space-y-2 rounded-md border border-border bg-secondary p-3">
          <p className="text-sm font-medium text-foreground">Copy “{revealed.name}” now. You won’t see it again.</p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-background px-2 py-1 text-xs">{revealed.key}</code>
            <Button type="button" size="sm" variant="outline" onClick={() => copy(revealed.key)}>
              <Copy className="mr-1 h-3.5 w-3.5" aria-hidden="true" /> Copy
            </Button>
          </div>
          <Button type="button" size="sm" variant="ghost" onClick={() => setRevealed(null)}>
            Done
          </Button>
        </div>
      )}

      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Input
          aria-label="Key name"
          placeholder="Name it, e.g. Export script"
          maxLength={64}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit" size="sm" isLoading={creating} disabled={!name.trim()}>
          {creating ? 'Creating…' : 'Create key'}
        </Button>
      </form>

      {loadError && <HelpText>Couldn’t load your keys. Refresh to try again.</HelpText>}
      {keys && keys.length === 0 && <HelpText>No keys yet.</HelpText>}
      {keys && keys.length > 0 && (
        <ul className="space-y-3">
          {keys.map((k) => (
            <li key={k.id} className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p
                  className={`truncate text-sm font-medium ${k.revokedAt ? 'line-through text-muted-foreground' : 'text-foreground'}`}
                >
                  {k.name} <span className="font-mono text-xs text-muted-foreground">…{k.hint}</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  Created {formatDate(k.createdAt)} ·{' '}
                  {k.revokedAt
                    ? `revoked ${formatDate(k.revokedAt)}`
                    : k.lastUsedAt
                      ? `last used ${formatDate(k.lastUsedAt)}`
                      : 'never used'}
                </p>
              </div>
              {!k.revokedAt && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={revoking === k.id}
                  onClick={() => setPendingRevoke(k)}
                >
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      <Dialog open={pendingRevoke !== null} onOpenChange={(open) => { if (!open && !revoking) setPendingRevoke(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke “{pendingRevoke?.name}”?</DialogTitle>
            <DialogDescription>
              Scripts using this key will stop working within 15 minutes.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setPendingRevoke(null)} disabled={revoking !== null}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" onClick={() => void confirmRevoke()} isLoading={revoking !== null}>
              Revoke key
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
