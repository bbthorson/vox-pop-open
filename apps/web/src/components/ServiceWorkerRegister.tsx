"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import { usePwaInstall } from "@/hooks/use-pwa-install";

/** Prevent duplicate "Update available" toasts across renders and SW checks */
let updateToastShown = false;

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
  if (updateToastShown) return;
  updateToastShown = true;

  toast("Update available", {
    description: "A new version is ready.",
    action: {
      label: "Refresh",
      onClick: () => {
        if (registration.waiting) {
          // Listen for the new SW to take over, then reload
          let refreshing = false;
          navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (!refreshing) {
              refreshing = true;
              window.location.reload();
            }
          });
          registration.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
        // Fallback reload in case controllerchange doesn't fire
        setTimeout(() => window.location.reload(), 1000);
      }
    },
    duration: 10000,
    onDismiss: () => { updateToastShown = false; },
  });
}