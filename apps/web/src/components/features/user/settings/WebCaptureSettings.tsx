'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@vox-pop/ui/components/ui/button';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { getSettingsSection, settingsItemsFor, type SettingsItemDescriptor } from 'shared/types/settings';
import { promptEmbedCode } from 'shared/types/prompt-share';
import { SETTINGS_ICONS, SettingsRow, publicPageUrl } from './primitives';

/**
 * Web & embed — at `/settings/web-capture`.
 *
 * Groups the web-based inbound levers together: your hosted public pages on
 * Vox Pop, the embeddable recorder widget, and (upcoming) widget branding so
 * creators can match the recorder to their own site.
 */
export default function WebCaptureSettings({ handle }: { handle: string | null }) {
  const items = settingsItemsFor(getSettingsSection('web-capture'), 'web');

  return (
    <div className="space-y-6">
      {items.map((item) => (
        <section key={item.id} id={item.id} className="scroll-mt-4 rounded-xl border border-border bg-card/50 p-5">
          <WebCaptureItem item={item} handle={handle} />
        </section>
      ))}
    </div>
  );
}

function WebCaptureItem({
  item,
  handle,
}: {
  item: SettingsItemDescriptor;
  handle: string | null;
}) {
  const Icon = SETTINGS_ICONS[item.icon];

  if (item.comingSoon) {
    return (
      <SettingsRow
        icon={Icon}
        label={item.label}
        blurb={item.blurb}
        right={
          <span className="rounded-full border border-border bg-muted/50 px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
            Soon
          </span>
        }
        muted
      />
    );
  }

  switch (item.id) {
    case 'hosted-pages':
      return <HostedPagesCard item={item} handle={handle} />;
    case 'embed-widget':
      return <EmbedWidgetCard item={item} handle={handle} />;
    default:
      return (
        <SettingsRow
          icon={Icon}
          label={item.label}
          blurb={item.blurb}
          right={<span className="text-xs text-muted-foreground">Not here yet</span>}
          muted
        />
      );
  }
}

function HostedPagesCard({
  item,
  handle,
}: {
  item: SettingsItemDescriptor;
  handle: string | null;
}) {
  const [copied, setCopied] = useState(false);
  const url = handle ? publicPageUrl(handle) : null;

  const copyUrl = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast.success('Public page URL copied');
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

      {url ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background/60 px-3 py-2">
          <code className="min-w-0 flex-1 truncate text-xs text-foreground">{url}</code>
          <Button type="button" variant="outline" size="sm" onClick={copyUrl}>
            {copied ? <Check className="h-3.5 w-3.5 mr-1.5" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button asChild variant="outline" size="sm">
            <a href={url} target="_blank" rel="noopener noreferrer">
              Open
              <ExternalLink className="h-3.5 w-3.5 ml-1.5" />
            </a>
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Set a handle in{' '}
          <Link href="/settings/profile" className="text-foreground underline underline-offset-2">
            Public profile
          </Link>{' '}
          to publish your hosted page.
        </p>
      )}
    </div>
  );
}

function EmbedWidgetCard({
  item,
  handle,
}: {
  item: SettingsItemDescriptor;
  handle: string | null;
}) {
  const [copied, setCopied] = useState(false);
  const handleDisplay = handle || 'your-handle';
  // The same builder as a prompt's Share dialog and the developer guide. This
  // used to be a hand-written string naming a `vox-pop-prompt.js` the embed
  // app never served and a `src` attribute the widget never read.
  const snippet = promptEmbedCode({ handle: handleDisplay, promptId: 'PROMPT_ID' }, APP_CONFIG.EMBED_BASE_URL);
  const docsUrl = `${APP_CONFIG.PUBLIC_BASE_URL}/developers/embed`;

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      toast.success('Embed snippet copied');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Could not copy snippet');
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-foreground">{item.label}</h2>
          <p className="text-xs text-muted-foreground mt-0.5">{item.blurb}</p>
        </div>
        <Button asChild variant="outline" size="sm">
          <a href={docsUrl} target="_blank" rel="noopener noreferrer">
            Embed docs
            <ExternalLink className="h-3.5 w-3.5 ml-1.5" />
          </a>
        </Button>
      </div>

      <div className="space-y-2 rounded-lg border border-border bg-background/60 p-3">
        <pre className="overflow-x-auto text-xs text-foreground leading-relaxed">
          <code>{snippet}</code>
        </pre>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            Replace <code>PROMPT_ID</code> with any prompt ID, or copy a ready-made snippet from a prompt’s Share sheet.
          </span>
          <Button type="button" variant="outline" size="sm" onClick={copySnippet}>
            {copied ? <Check className="h-3.5 w-3.5 mr-1.5" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
      </div>
    </div>
  );
}
