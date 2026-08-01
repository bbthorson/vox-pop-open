import React from 'react';
import { EditorialNotice, EDITORIAL_NOTICE_ACTION_CLASS } from './EditorialNotice';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';

export function NotFoundNotice() {
  return (
    <EditorialNotice
      title="No line here"
      action={
        <a href="/" className={EDITORIAL_NOTICE_ACTION_CLASS}>
          Go to {APP_CONFIG.NAME}
        </a>
      }
    >
      This handle doesn&apos;t exist, or the creator has changed it. Check the
      spelling — handles look like <span className="text-ink-strong">@name</span>.
    </EditorialNotice>
  );
}
