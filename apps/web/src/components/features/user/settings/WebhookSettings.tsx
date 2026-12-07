'use client';

import React from 'react';
import { getSettingsSection, settingsItemsFor, type SettingsItemDescriptor } from 'shared/types/settings';
import InboundWebhooksPanel from './InboundWebhooksPanel';
import { SettingsRow } from './primitives';

/**
 * Inbound webhooks — at `/settings/webhooks`.
 *
 * Lives under the `Inbound channels` hub group alongside Web & embed and Phone
 * & voicemail, because an inbound webhook is a channel that pushes audio into
 * your inbox rather than an external read/export integration.
 */
export default function WebhookSettings() {
  const items = settingsItemsFor(getSettingsSection('webhooks'), 'web');

  return (
    <div className="space-y-6">
      {items.map((item) => (
        <section key={item.id} id={item.id} className="scroll-mt-4 rounded-xl border border-border bg-card/50 p-5">
          <WebhookItem item={item} />
        </section>
      ))}
    </div>
  );
}

function WebhookItem({ item }: { item: SettingsItemDescriptor }) {
  switch (item.id) {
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
