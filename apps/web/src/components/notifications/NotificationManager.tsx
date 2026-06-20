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

  // This component doesn't render anything itself in the main DOM,
  // but it provides the button in the settings page.
  // For a real app, you might have a dedicated settings UI for this.
  // We will add a button to `src/app/settings/page.tsx` to call `requestPermissionAndGetToken`.
  return null;
};

// Export a button that can be used in the settings page
export const EnableNotificationsButton: React.FC = () => {
  const {
    permission,
    fcmSupported,
    isTokenStored,
    requestPermission,
    disableNotifications
  } = useNotifications();

  if (!fcmSupported) return null;

  if (permission === 'denied') {
    return (
      <Button onClick={requestPermission} variant="outline" size="sm">
        <BellOff className="mr-2 h-4 w-4" />
        Enable Notifications
      </Button>
    );
  }

  if (isTokenStored) {
    return (
      <Button onClick={disableNotifications} variant="outline" size="sm">
        <BellOff className="mr-2 h-4 w-4" />
        Disable Notifications
      </Button>
    );
  }

  return (
    <Button onClick={requestPermission} variant="default" size="sm">
      <Bell className="mr-2 h-4 w-4" />
      Enable Notifications
    </Button>
  );
};

export default NotificationManager;
