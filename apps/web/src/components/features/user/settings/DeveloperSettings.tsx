'use client';

import React from 'react';
import { getSettingsSection, settingsItemsFor, type SettingsItemDescriptor } from 'shared/types/settings';
import ApiKeysPanel from './ApiKeysPanel';
import InboundWebhooksPanel from './InboundWebhooksPanel';
import { SettingsRow } from './primitives';

/**
 * Developers — at `/settings/developers`. Programmatic access to your own data.
 *
 * API keys lived in Account & security until 2026-12-04, as a "Developer" card
 * between the Bluesky identity and account deletion. They are not an account
 * setting, and the things that join them here (exports, webhooks, the API docs)
 * would have made Account the place everything goes by default.
 *
 * Web-only (`platforms: ['web']`): scripts are a desktop concern, and the
 * call-app has nowhere to paste a key.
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
    case 'inbound-webhooks':
      return <InboundWebhooksPanel item={item} />;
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
