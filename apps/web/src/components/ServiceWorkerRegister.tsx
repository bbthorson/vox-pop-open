"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import { usePwaInstall } from "@/hooks/use-pwa-install";

/**
 * Prevent duplicate "Update available" toasts.
 *
 * Two layers, because the dedup has to survive a full page reload:
 *
 *  - `updateToastShown` (in-memory) covers re-renders + multiple SW events
 *    within a single page load.
 *  - `sessionStorage` covers reloads. `sw.js` intentionally does NOT call
 *    `skipWaiting()` (manual update control), so a freshly-installed worker
 *    sits in `waiting` until the user activates it. `registration.waiting` is
 *    therefore truthy on *every* subsequent load — which made the toast
 *    re-fire after every refresh, since the in-memory flag resets on reload.
 *    The session flag scopes the prompt to one-per-tab-session.
 *
 * The flag is cleared on `controllerchange` (the update actually took over) so
 * a genuinely newer version arriving later in the same session still prompts;
 * a fresh tab starts with empty sessionStorage and prompts once as expected.
 */
let updateToastShown = false;
const UPDATE_TOAST_SESSION_KEY = "voxpop:update-toast-shown";

function alreadyPromptedThisSession(): boolean {
  if (updateToastShown) return true;
  try {
    if (typeof window === "undefined") return false;
    return window.sessionStorage.getItem(UPDATE_TOAST_SESSION_KEY) === "1";
  } catch {
    // sessionStorage can throw (private mode, blocked storage). Fall back to
    // the in-memory guard only.
    return false;
  }
}

function markPrompted() {
  updateToastShown = true;
  try {
    if (typeof window !== "undefined") {
      window.sessionStorage.setItem(UPDATE_TOAST_SESSION_KEY, "1");
    }
  } catch {
    // Ignore — the in-memory guard still suppresses within this page load.
  }
}

function clearPrompted() {
  updateToastShown = false;
  try {
    if (typeof window !== "undefined") {
      window.sessionStorage.removeItem(UPDATE_TOAST_SESSION_KEY);
    }
  } catch {
    // Ignore.
  }
}

export default function ServiceWorkerRegister() {
  const { canInstall, promptInstall, dismiss } = usePwaInstall();

  // Show install toast after a short delay once the prompt is available
  useEffect(() => {
    if (!canInstall) return;
    const timer = setTimeout(() => {
      toast("Install Vox Pop", {
        description: "Add to your home screen for the best experience.",
        action: { label: "Install", onClick: promptInstall },
        duration: 15000,
        onDismiss: dismiss,
      });
    }, 30000);
    return () => clearTimeout(timer);
  }, [canInstall, promptInstall, dismiss]);

  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

    const handleSW = async () => {
      try {
        const registration = await navigator.serviceWorker.register("/sw.js");
        console.log("Service worker registered:", registration);

        // Check if there's an update waiting
        if (registration.waiting) {
          promptNewVersion(registration);
        }

        // Detect when a new SW is found
        registration.onupdatefound = () => {
          const newWorker = registration.installing;
          if (newWorker) {
            newWorker.onstatechange = () => {
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                promptNewVersion(registration);
              }
            };
          }
        };
      } catch (err) {
        console.error("Service worker registration failed:", err);
      }
    };

    // If the document already finished loading by the time this effect runs
    // (common with React mounting after `load`), call the handler directly —
    // otherwise the `load` event has already fired and will never fire again.
    if (document.readyState === "complete") {
      handleSW();
    } else {
      window.addEventListener("load", handleSW, { once: true });
    }
  }, []);

  return null;
}

function promptNewVersion(registration: ServiceWorkerRegistration) {
  if (alreadyPromptedThisSession()) return;
  markPrompted();

  toast("Update available", {
    description: "A new version is ready.",
    action: {
      label: "Refresh",
      onClick: () => {
        // Reload exactly once — whichever of controllerchange / the fallback
        // timer fires first wins.
        let refreshing = false;
        const reloadOnce = () => {
          if (refreshing) return;
          refreshing = true;
          window.location.reload();
        };
        if (registration.waiting) {
          navigator.serviceWorker.addEventListener('controllerchange', () => {
            // The update has taken over — clear the session guard so a future
            // (newer still) version can prompt again after this reload.
            clearPrompted();
            reloadOnce();
          });
          registration.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
        // Fallback reload in case controllerchange doesn't fire.
        setTimeout(reloadOnce, 1000);
      }
    },
    // Persist until the user acts. The toast now shows at most once per tab
    // session, so a short auto-dismiss could make a user away from the screen
    // miss the update entirely. Infinity forces an explicit Refresh or dismiss.
    duration: Infinity,
    // Intentionally do NOT clear the guard on dismiss: a dismissed update
    // should stay quiet for the rest of the session rather than re-nag on the
    // next refresh (the original every-reload bug).
  });
}