'use client';

import React from 'react';
import { EnableNotificationsButton } from '@/components/notifications/NotificationManager';
import { getSettingsSection, settingsItemsFor, type SettingsItemDescriptor } from 'shared/types/settings';
import { HelpText, SETTINGS_ICONS, SettingsGroup, SettingsRow } from './primitives';

/**
 * Notifications — at `/settings/notifications`.
 *
 * Its own section rather than a row under Account & security: an alert is not
 * an account fact, and this is where per-event and per-channel preferences
 * will land when they exist. Today it is one row, the push switch for this
 * browser.
 *
 * Same dispatch shape as `AccountItem`: items come from `SETTINGS_SECTIONS`,
 * and an id with no case still renders as its own descriptor rather than
 * vanishing.
 */
export default function NotificationSettings() {
  const items = settingsItemsFor(getSettingsSection('notifications'), 'web');

  return (
    <div className="space-y-6">
      <SettingsGroup title="On this device" description="Each browser and phone is switched on separately.">
        {items.map((item) => (
          <NotificationItem key={item.id} item={item} />
        ))}
        <HelpText>Turning alerts off here doesn&apos;t affect the Vox Pop app on your phone.</HelpText>
      </SettingsGroup>
    </div>
  );
}

function NotificationItem({ item }: { item: SettingsItemDescriptor }) {
  const Icon = SETTINGS_ICONS[item.icon];
  switch (item.id) {
    case 'push':
      return <SettingsRow icon={Icon} label={item.label} blurb={item.blurb} right={<EnableNotificationsButton />} />;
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
