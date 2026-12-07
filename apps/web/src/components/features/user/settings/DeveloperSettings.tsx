'use client';

import React from 'react';
import { getSettingsSection, settingsItemsFor, type SettingsItemDescriptor } from 'shared/types/settings';
import ApiKeysPanel from './ApiKeysPanel';
import McpPanel from './McpPanel';
import { SettingsRow } from './primitives';

/**
 * API & MCP — at `/settings/developers`. External integrations and programmatic
 * access to your inbox (API keys + read-only MCP server).
 *
 * Inbound webhooks moved to `/settings/webhooks` under `Inbound channels` so
 * every lever that pushes audio in lives together.
 *
 * Web-only (`platforms: ['web']`): scripts and MCP clients are a desktop
 * concern, and the call-app has nowhere to paste a key.
 */
export default function DeveloperSettings() {
  const items = settingsItemsFor(getSettingsSection('developers'), 'web');

  return (
    <div className="space-y-6">
      {/* A bare card rather than a titled `SettingsGroup`: each item's
          control already leads with its own label and blurb, so a group
          heading would say "API keys" twice. */}
      {items.map((item) => (
        <section key={item.id} id={item.id} className="scroll-mt-4 rounded-xl border border-border bg-card/50 p-5">
          <DeveloperItem item={item} />
        </section>
      ))}
    </div>
  );
}

/**
 * Descriptor id → control, the same dispatch shape as `AccountItem`. The
 * `default` branch keeps a newly registered item visible as its own row instead
 * of vanishing because nobody added a case here.
 */
function DeveloperItem({ item }: { item: SettingsItemDescriptor }) {
  switch (item.id) {
    case 'api-keys':
      return <ApiKeysPanel item={item} />;
    case 'mcp':
      return <McpPanel item={item} />;
    default:
      return (
        <SettingsRow
          label={item.label}
          blurb={item.blurb}
          right={<span className="text-xs text-muted-foreground">Not here yet</span>}
          muted
        />
      );
  }
}
