'use client';

import React, { useEffect, useState } from 'react';
import { useNotifications } from '@/hooks/use-notifications';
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

export function PermissionCheckModal() {
    const { permission, fcmSupported, requestPermission, isLoading } = useNotifications();
    const [isOpen, setIsOpen] = useState(false);
    const [hasPrompted, setHasPrompted] = useState(false);

    useEffect(() => {
        // Only prompt once per session to avoid annoyance if they dismiss it
        // Logic: If permission is 'default' (user hasn't decided), show the modal.
        if (!isLoading && fcmSupported && permission === 'default' && !hasPrompted) {
            // Small delay to let the dashboard load first
            const timer = setTimeout(() => {
                setIsOpen(true);
                setHasPrompted(true);
            }, TIMING.TOAST_RESET);
            return () => clearTimeout(timer);
        }
    }, [permission, isLoading, fcmSupported, hasPrompted]);

    const handleEnable = async () => {
        const granted = await requestPermission();
        if (granted) {
            setIsOpen(false);
        }
        // If denied, the modal stays open? Or we close it? 
        // Usually better to close it so they aren't stuck. 
        // requestPermission will toast 'Notifications Denied' if denied.
        setIsOpen(false);
    };

    const handleSkip = () => {
        setIsOpen(false);
    };

    if (!fcmSupported) return null;

    return (
        <Dialog open={isOpen} onOpenChange={setIsOpen}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <div className="mx-auto bg-primary/10 w-12 h-12 rounded-full flex items-center justify-center mb-4">
                        <Bell className="h-6 w-6 text-primary" />
                    </div>
                    <DialogTitle className="text-center">Don&apos;t miss a beat</DialogTitle>
                    <DialogDescription className="text-center">
                        Enable notifications to know when you get new replies to your prompts.
                    </DialogDescription>
                </DialogHeader>
                <DialogFooter className="sm:justify-center gap-2 mt-4">
                    <Button variant="outline" onClick={handleSkip}>
                        Maybe Later
                    </Button>
                    <Button onClick={handleEnable}>
                        Enable Notifications
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
