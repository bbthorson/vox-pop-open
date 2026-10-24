'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useNotifications } from '@/hooks/use-notifications';
import { useBadgeCounts } from '@/hooks/use-badge-counts';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from '@vox-pop/ui/components/ui/dialog';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Bell } from 'lucide-react';
import { TIMING } from '@/config/timing';

/**
 * The one-time "turn on notifications?" prompt, mounted by the dashboard layout.
 *
 * ## It used to open over an empty dashboard, on every load
 *
 * Two separate problems, both of them July's audit finding **M2**:
 *
 * 1. **It asked before the product had done anything.** A brand-new account
 *    with no replies got a modal offering to notify it about replies. That is
 *    the permission prompt every browser-UX guide names as the one to avoid: ask
 *    at the moment the answer is obviously yes, not on arrival. It now waits for
 *    `unreadCount > 0` — the user has actually received a reply, which is the
 *    "meaningful trigger" the audit asked for and is already polled by the badge
 *    counts, so it costs no extra request.
 *
 * 2. **Dismissal did not survive a reload.** `hasPrompted` was component state,
 *    so every full page load re-armed the timer and re-prompted. "Maybe later"
 *    now writes to `localStorage` and is honoured for good.
 *
 * Between the two, the modal was reliably the first thing a returning user
 * touched — a full-screen overlay swallowing the first click on the dashboard.
 *
 * ## Storage is best-effort
 *
 * `localStorage` throws in a private window and with site data blocked, and can
 * come back empty on a different device. Every access is guarded, and the
 * fallback is the pre-existing behaviour (prompt once per session) rather than a
 * crash — a re-ask is a far smaller failure than a broken dashboard.
 */

/** Set once the user answers — either way. Presence is the whole signal. */
const DISMISSED_KEY = 'vp_notification_prompt_answered';

function readDismissed(): boolean {
    try {
        return window.localStorage.getItem(DISMISSED_KEY) !== null;
    } catch {
        // Private window / blocked site data. Treat as "not answered" and fall
        // back to the session-scoped guard below.
        return false;
    }
}

function writeDismissed(): void {
    try {
        window.localStorage.setItem(DISMISSED_KEY, new Date().toISOString());
    } catch {
        // Nothing to do — `hasAnswered` still suppresses it for this session.
    }
}

export function PermissionCheckModal() {
    const { permission, pushSupported, requestPermission, isLoading } = useNotifications();
    const { counts } = useBadgeCounts();
    const [isOpen, setIsOpen] = useState(false);
    const [hasAnswered, setHasAnswered] = useState(false);

    // The trigger: supported, undecided, not already answered (this session or
    // any previous one), and the user has a reply waiting. `permission` is
    // 'default' only while the browser has neither granted nor denied — a denied
    // permission is excluded here, which is right, because
    // `Notification.requestPermission()` resolves denied without prompting and
    // the modal could not do anything about it.
    const shouldPrompt =
        !isLoading &&
        pushSupported &&
        permission === 'default' &&
        !hasAnswered &&
        counts.unreadCount > 0;

    useEffect(() => {
        if (!shouldPrompt) return;
        // A short delay so the modal follows the dashboard rather than racing
        // it — the list should be on screen and readable first. The dismissal
        // check runs inside the timer too, so the effect body never sets state
        // synchronously; either way `hasAnswered` ends up true.
        const timer = setTimeout(() => {
            setHasAnswered(true);
            if (readDismissed()) return;
            setIsOpen(true);
        }, TIMING.TOAST_RESET);
        return () => clearTimeout(timer);
    }, [shouldPrompt]);

    /** Answering at all — yes or no — is what we remember. */
    const close = useCallback(() => {
        writeDismissed();
        setHasAnswered(true);
        setIsOpen(false);
    }, []);

    const handleEnable = useCallback(async () => {
        // Closes either way. `requestPermission` reports its own outcome via a
        // toast, and a granted/denied branch here would only decide whether to
        // leave a modal open that has nothing left to offer.
        await requestPermission();
        close();
    }, [requestPermission, close]);

    if (!pushSupported) return null;

    return (
        <Dialog open={isOpen} onOpenChange={(open) => (open ? setIsOpen(true) : close())}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <div className="mx-auto bg-primary/10 w-12 h-12 rounded-full flex items-center justify-center mb-4">
                        <Bell className="h-6 w-6 text-primary" />
                    </div>
                    <DialogTitle className="text-center">Don&apos;t miss a beat</DialogTitle>
                    <DialogDescription className="text-center">
                        Get notified when someone replies to one of your prompts.
                    </DialogDescription>
                </DialogHeader>
                <DialogFooter className="sm:justify-center gap-2 mt-4">
                    <Button variant="outline" onClick={close}>
                        Not now
                    </Button>
                    <Button onClick={handleEnable}>Turn on notifications</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
