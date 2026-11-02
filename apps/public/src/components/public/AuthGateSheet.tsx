'use client';

import {
    Sheet,
    SheetContent,
    SheetHeader,
    SheetTitle,
    SheetDescription,
} from '@vox-pop/ui/components/ui/sheet';
import { AuthGate } from './AuthGate';
import { useTwoDotsAuth } from './TwoDotsAuthContext';
import type { ReplyTarget } from './AuthGate';

/**
 * AuthGateSheet — bottom-sheet wrapper for AuthGate.
 *
 * Replaces the previous pattern where AuthGate took over the connection
 * area between the two dots. In the editorial layout the dots and the
 * prompt hero stay visible while the sheet slides up, anchoring the user.
 *
 * (Historical note: this used to document reading a `bottomDotAction` from
 * TwoDotsAuthContext and surfacing it as "the sheet's primary footer button".
 * No such footer was ever built — AuthGate renders its own actions inline —
 * so the whole channel was write-only and has been removed.)
 */
export function AuthGateSheet({
    replyTarget,
    notice,
}: {
    replyTarget: ReplyTarget;
    /** Why the last AT Protocol sign-in failed, when it did. */
    notice?: string | null;
}) {
    const { authGate } = useTwoDotsAuth();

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
                        Your reply stays private. Signing in just ties it to a real person.
                    </SheetDescription>
                </SheetHeader>

                <div className="mt-4 flex flex-col items-center">
                    {/* Cancellation is handled by `onOpenChange` above (close
                        button, backdrop, Esc) — the gate doesn't take a
                        callback for it. */}
                    {handlers && (
                        <AuthGate
                            onAuthenticated={handlers.onAuthenticated}
                            audioBlob={handlers.audioBlob}
                            replyTarget={replyTarget}
                            notice={notice}
                        />
                    )}
                </div>

            </SheetContent>
        </Sheet>
    );
}
