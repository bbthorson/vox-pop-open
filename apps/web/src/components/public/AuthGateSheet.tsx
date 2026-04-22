'use client';

import React from 'react';
import {
    Sheet,
    SheetContent,
    SheetHeader,
    SheetTitle,
    SheetDescription,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Loader2 } from 'lucide-react';
import { AuthGate } from './AuthGate';
import { useTwoDotsAuth } from './TwoDotsAuthContext';

/**
 * AuthGateSheet — bottom-sheet wrapper for AuthGate.
 *
 * Replaces the previous pattern where AuthGate took over the connection
 * area between the two dots. In the editorial layout the dots and the
 * prompt hero stay visible while the sheet slides up, anchoring the user.
 *
 * Reads `bottomDotAction` from TwoDotsAuthContext — when AuthGate is on
 * the `dialpad` phase and digits are complete, it publishes a `dial`
 * action that we surface as the sheet's primary footer button.
 */
export function AuthGateSheet() {
    const { authGate, bottomDotAction } = useTwoDotsAuth();

    const handlers = authGate.handlers;

    return (
        <Sheet
            open={authGate.isActive}
            onOpenChange={(open) => {
                if (!open) handlers?.onCancel();
            }}
        >
            <SheetContent
                side="bottom"
                // Radix renders the sheet through a portal under <body>, which
                // is outside the `.theme-editorial` scope that AppLayout puts
                // on Shell. Apply the class directly here so editorial tokens
                // (text-ink-*, border-accent-warm, etc.) resolve inside the
                // sheet. Safe to always apply — AuthGateSheet is only mounted
                // on editorial public pages.
                className="theme-editorial mx-auto w-full sm:max-w-md rounded-t-2xl border-t pb-8 pt-6 max-h-[90vh] overflow-y-auto"
            >
                <SheetHeader className="text-center">
                    <SheetTitle className="font-heading text-xl text-ink-strong">
                        Sign in to send your reply
                    </SheetTitle>
                    <SheetDescription className="text-ink-muted">
                        We use your phone number to keep replies connected to a real person.
                    </SheetDescription>
                </SheetHeader>

                <div className="mt-4 flex flex-col items-center">
                    {handlers && (
                        <AuthGate
                            onAuthenticated={handlers.onAuthenticated}
                            onCancel={handlers.onCancel}
                        />
                    )}
                </div>

                {/*
                  Primary submit rendered in the sheet footer rather than on the
                  bottom dot. AuthGate publishes the submit trigger via
                  `bottomDotAction` — we read it here and surface it as the main
                  CTA when the dialpad is complete.
                */}
                {bottomDotAction?.mode === 'dial' && (
                    <div className="mt-6">
                        <Button
                            onClick={bottomDotAction.onTrigger}
                            className="w-full"
                            size="lg"
                        >
                            Send verification code
                        </Button>
                    </div>
                )}
            </SheetContent>
        </Sheet>
    );
}

/**
 * Small inline indicator shown on the prompt page while the auth gate is
 * open — replaces the idle reply dot so the user knows their recorded audio
 * is safe while they authenticate.
 */
export function AuthGatePendingIndicator() {
    return (
        <div className="flex flex-col items-center gap-2">
            <Loader2 className="h-6 w-6 text-accent-warm animate-spin" aria-hidden="true" />
            <span className="text-xs text-ink-muted">Recording saved</span>
        </div>
    );
}
