'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Copy, Link2 } from 'lucide-react';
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

/** `GET /api/v1/users/me/inbound-webhooks` item. */
export interface InboundWebhookView {
  id: string;
  name: string;
  promptId: string | null;
  ingestUrl: string;
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

interface PromptOption {
  id: string;
  title: string;
}

const WEBHOOKS_PATH = '/users/me/inbound-webhooks';

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * Inbound webhooks — the `inbound-webhooks` item in Developers (`/settings/developers`).
 *
 * Gives a creator a dedicated `POST /api/v1/ingest/{id}` URL and bearer token
 * so any external phone provider (Telnyx, Asterisk, Vonage, their own Twilio
 * number) or custom script can push audio recordings straight into their inbox
 * without using Vox Pop's Twilio infrastructure.
 */
export default function InboundWebhooksPanel({ item }: { item: SettingsItemDescriptor }) {
  const authenticatedApi = useAuthenticatedApi();
  const [webhooks, setWebhooks] = useState<InboundWebhookView[] | null>(null);
  const [prompts, setPrompts] = useState<PromptOption[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [name, setName] = useState('');
  const [promptId, setPromptId] = useState<string>('');
  const [creating, setCreating] = useState(false);
  const [revealed, setRevealed] = useState<{ name: string; ingestUrl: string; token: string } | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<InboundWebhookView | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);

  const fetchWebhooks = useCallback(
    async () => (await authenticatedApi.getData<{ items: InboundWebhookView[] }>(WEBHOOKS_PATH)).items,
    [authenticatedApi],
  );

  const load = useCallback(async () => {
    try {
      setWebhooks(await fetchWebhooks());
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [fetchWebhooks]);

  useEffect(() => {
    let live = true;
    fetchWebhooks().then(
      (items) => {
        if (!live) return;
        setWebhooks(items);
        setLoadError(false);
      },
      () => {
        if (live) setLoadError(true);
      },
    );
    // Optional prompt list for the target-prompt selector; failure falls back to default routing.
    authenticatedApi
      .getData<{ items?: Array<{ id?: string; title?: string; text?: string }> }>('/prompts?limit=50')
      .then((res) => {
        if (!live || !Array.isArray(res.items)) return;
        setPrompts(
          res.items
            .filter((p): p is { id: string; title?: string; text?: string } => typeof p.id === 'string' && p.id.length > 0)
            .map((p) => ({ id: p.id, title: p.title || p.text || p.id })),
        );
      })
      .catch(() => {
        // Non-critical: the creator can still create webhooks targeting their default prompt.
      });
    return () => {
      live = false;
    };
  }, [authenticatedApi, fetchWebhooks]);

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setCreating(true);
    try {
      const created = await authenticatedApi.postData<InboundWebhookView & { token: string }>(WEBHOOKS_PATH, {
        name: trimmed,
        promptId: promptId || null,
      });
      setRevealed({ name: created.name, ingestUrl: created.ingestUrl, token: created.token });
      setName('');
      setPromptId('');
      await load();
    } catch (err) {
      toast.error((err as Error).message || 'Couldn’t create the inbound webhook.');
    } finally {
      setCreating(false);
    }
  };

  const confirmRevoke = async () => {
    if (!pendingRevoke) return;
    const target = pendingRevoke;
    setRevoking(target.id);
    try {
      await authenticatedApi.deleteData(`${WEBHOOKS_PATH}/${encodeURIComponent(target.id)}`);
      toast.success('Inbound webhook revoked.');
      setPendingRevoke(null);
      await load();
    } catch (err) {
      toast.error((err as Error).message || 'Couldn’t revoke the inbound webhook.');
    } finally {
      setRevoking(null);
    }
  };

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied.`);
    } catch {
      toast.error(`Couldn’t copy ${label.toLowerCase()}.`);
    }
  };

  const promptTitleFor = (id: string | null): string => {
    if (!id) return 'Default voicemail / latest prompt';
    return prompts.find((p) => p.id === id)?.title ?? id;
  };

  return (
    <div className="space-y-4">
      <SettingsRow
        label={item.label}
        blurb={item.blurb}
        right={
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            BYO audio
          </span>
        }
      />

      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && name.trim() && !creating) void create();
          }}
          placeholder="Label (e.g. My Telnyx hotline)"
          aria-label="Inbound webhook label"
          maxLength={64}
          className="flex-1"
        />
        {prompts.length > 0 && (
          <select
            value={promptId}
            onChange={(e) => setPromptId(e.target.value)}
            aria-label="Target prompt"
            className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground"
          >
            <option value="">Default voicemail / latest prompt</option>
            {prompts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        )}
        <Button type="button" onClick={create} disabled={!name.trim() || creating}>
          {creating ? 'Creating…' : 'Create webhook'}
        </Button>
      </div>

      {revealed && (
        <div
          role="status"
          className="space-y-3 rounded-lg border border-primary/40 bg-primary/5 p-4 text-sm"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="font-medium text-foreground">
                Save your token for &ldquo;{revealed.name}&rdquo;
              </p>
              <p className="text-xs text-muted-foreground">
                This bearer token is shown once. Point your phone provider, PBX, or script at the POST URL below.
              </p>
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={() => setRevealed(null)}>
              Done
            </Button>
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <code className="flex-1 overflow-x-auto rounded bg-background px-2.5 py-1.5 font-mono text-xs">
                {revealed.ingestUrl}
              </code>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void copyText(revealed.ingestUrl, 'Webhook URL')}
              >
                <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                Copy URL
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 overflow-x-auto rounded bg-background px-2.5 py-1.5 font-mono text-xs">
                {revealed.token}
              </code>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void copyText(revealed.token, 'Webhook token')}
              >
                <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                Copy token
              </Button>
            </div>
          </div>

          <pre className="overflow-x-auto rounded bg-background p-2.5 font-mono text-xs text-muted-foreground">
{`curl -X POST "${revealed.ingestUrl}" \\
  -H "Authorization: Bearer ${revealed.token}" \\
  -F "file=@voicemail.mp3"`}
          </pre>
        </div>
      )}

      {loadError ? (
        <p className="text-sm text-destructive">Couldn’t load inbound webhooks. Refresh to try again.</p>
      ) : webhooks === null ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : webhooks.length === 0 ? (
        <HelpText>
          No inbound webhooks yet. Create one to get a dedicated POST URL and bearer token for your own phone number or
          audio pipeline.
        </HelpText>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {webhooks.map((w) => {
            const isRevoked = w.revokedAt !== null;
            return (
              <li key={w.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={isRevoked ? 'font-medium text-muted-foreground line-through' : 'font-medium text-foreground'}>
                      {w.name}
                    </span>
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                      …{w.hint}
                    </code>
                    {isRevoked && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">Revoked</span>
                    )}
                  </div>
                  <p className="truncate font-mono text-xs text-muted-foreground">{w.ingestUrl}</p>
                  <p className="text-xs text-muted-foreground">
                    Target: {promptTitleFor(w.promptId)} · Created {formatDate(w.createdAt)}
                    {w.lastUsedAt ? ` · Last used ${formatDate(w.lastUsedAt)}` : ' · Never used'}
                  </p>
                </div>
                {!isRevoked && (
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void copyText(w.ingestUrl, 'Webhook URL')}
                    >
                      <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                      Copy URL
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={revoking === w.id}
                      onClick={() => setPendingRevoke(w)}
                    >
                      Revoke
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={pendingRevoke !== null} onOpenChange={(open) => !open && setPendingRevoke(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke inbound webhook?</DialogTitle>
            <DialogDescription>
              Anything posting to &ldquo;{pendingRevoke?.name}&rdquo; with token ending in …{pendingRevoke?.hint} will
              immediately receive 401 Unauthorized.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPendingRevoke(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={revoking !== null}
              onClick={() => void confirmRevoke()}
            >
              {revoking ? 'Revoking…' : 'Revoke webhook'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
