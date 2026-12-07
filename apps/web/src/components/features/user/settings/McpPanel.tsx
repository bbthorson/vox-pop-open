'use client';

import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@vox-pop/ui/components/ui/button';
import type { SettingsItemDescriptor } from 'shared/types/settings';

const MCP_ENDPOINT_URL = `${(process.env.NEXT_PUBLIC_API_BASE_URL || 'https://api.voxpop.audio').replace(/\/+$/, '')}/mcp`;

/**
 * MCP server — the `mcp` item under Integrations & API (`/settings/developers`).
 *
 * Surfaces the read-only MCP endpoint URL so creators can add Vox Pop to
 * Claude, Cursor, or any other MCP-compatible client using OAuth.
 */
export default function McpPanel({ item }: { item: SettingsItemDescriptor }) {
  const [copied, setCopied] = useState(false);

  const copyEndpoint = async () => {
    try {
      await navigator.clipboard.writeText(MCP_ENDPOINT_URL);
      setCopied(true);
      toast.success('MCP endpoint URL copied');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Could not copy URL');
    }
  };

  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-sm font-semibold text-foreground">{item.label}</h2>
        <p className="text-xs text-muted-foreground mt-0.5">{item.blurb}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background/60 px-3 py-2">
        <code className="min-w-0 flex-1 truncate text-xs text-foreground">{MCP_ENDPOINT_URL}</code>
        <Button type="button" variant="outline" size="sm" onClick={copyEndpoint}>
          {copied ? <Check className="h-3.5 w-3.5 mr-1.5" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>

      <p className="text-xs text-muted-foreground">
        Add this URL as a remote MCP server in your AI client. It signs in through your Vox Pop account via OAuth and
        provides read-only access to your prompts, replies, and listener history.
      </p>
    </div>
  );
}
