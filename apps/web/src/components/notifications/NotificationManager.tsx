'use client';

import React, { useEffect } from 'react';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { registerForegroundMessageListener } from '@/lib/firebase/foreground-messages';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Bell, BellOff } from 'lucide-react';
import { useBadgeCounts } from '@/hooks/use-badge-counts';
import { useNotifications } from '@/hooks/use-notifications';

// VAPID key is now managed in useNotifications hook

const NotificationManager: React.FC = () => {
  const authState = useAuthState();
  const { counts } = useBadgeCounts();

  const isSignedIn = authState.status === 'signed-in';

  // Subscribe to FCM foreground-message toasts. The support probe inside the
  // helper is cached, so the wasteful re-probe on cross-group remounts is gone
  // (docs/tech-debt.md → "NotificationManager re-mounts on cross-group
  // navigation"); the cheap `onMessage` subscription stays tied to this
  // effect's lifecycle, so it's torn down on unmount / sign-out rather than
  // lingering and toasting another user's notification on a shared browser.
  useEffect(() => {
    if (!isSignedIn) return;
    return registerForegroundMessageListener();
  }, [isSignedIn]);

  // Handle App Badge updates based on unread count
  useEffect(() => {
    if (!isSignedIn) {
      // Clear any stale badge left from a prior signed-in session. The
      // effect no longer falls through to the unreadCount===0 clear path
      // below now that it's gated on isSignedIn, so do it explicitly on
      // the signed-out transition.
      if ('clearAppBadge' in navigator) {
        navigator.clearAppBadge().catch((e) => {
          console.error("Error clearing app badge:", e);
        });
      }
      return;
    }
    // Only run if the API is supported
    if ('setAppBadge' in navigator) {
      if (counts.unreadCount > 0) {
        navigator.setAppBadge(counts.unreadCount).catch((e) => {
          console.error("Error setting app badge:", e);
        });
      } else {
        navigator.clearAppBadge().catch((e) => {
          console.error("Error clearing app badge:", e);
        });
      }
    }
  }, [isSignedIn, counts.unreadCount]);

  // Only render notification logic if user is authenticated. The signed-out
  // server/hydration snapshot means "not yet signed-in" falls through here
  // too — a single clean transition (see the AuthPort SSR nuance). Note the
  // effects above are *also* gated on `isSignedIn`: React runs hooks before
  // this return, so the guard here alone would not stop them from firing for
  // a signed-out user (the nit Gemini surfaced in PR #540).
  if (!isSignedIn) return null;

  // Renders nothing itself — the effects above are the whole job. The visible
  // control is `EnableNotificationsButton` below, mounted by the Notifications
  // row of `/settings/account`.
  return null;
};

/**
 * The right-hand control of the "Notifications" row in
 * `/settings/account`. Always renders something — the row that hosts it has a
 * label and a blurb, so returning `null` left a settings line with an empty
 * right side that read as broken rather than as unavailable.
 *
 * The two unavailable cases are distinct and neither is a button:
 *
 *  - **Unsupported** (`!fcmSupported`): no service worker / Push API — iOS
 *    Safari outside an installed PWA is the common one. Nothing to click.
 *  - **Denied**: the user, or their browser's defaults, refused the permission
 *    and the refusal is sticky. This used to render an "Enable" button that
 *    called `requestPermission()`; `Notification.requestPermission()` resolves
 *    `denied` immediately without prompting, so the button could only ever
 *    produce a "Notifications denied" toast. The fix is the address of the real
 *    control, which is in browser settings and not on this page.
 */
export const EnableNotificationsButton: React.FC = () => {
  const {
    permission,
    fcmSupported,
    isTokenStored,
    requestPermission,
    disableNotifications
  } = useNotifications();

  if (!fcmSupported) {
    return (
      <span className="text-xs text-muted-foreground">Not supported on this browser</span>
    );
  }

  if (permission === 'denied') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <BellOff className="h-3.5 w-3.5 flex-shrink-0" aria-hidden />
        Blocked in your browser settings
      </span>
    );
  }

  if (isTokenStored) {
    return (
      <Button onClick={disableNotifications} variant="outline" size="sm">
        <BellOff className="mr-2 h-4 w-4" />
        Turn off
      </Button>
    );
  }

  return (
    // Outline, like every other row action in settings ("Add phone", "Turn
    // off"). The filled primary is kept for a screen's one submit, and a filled
    // button in a row made this the loudest thing on Account & security.
    <Button onClick={requestPermission} variant="outline" size="sm">
      <Bell className="mr-2 h-4 w-4" />
      Turn on
    </Button>
  );
};

export default NotificationManager;
