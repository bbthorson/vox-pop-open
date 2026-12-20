'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { resolveBase } from '@vox-pop/bff-client/client';
import { Button } from '@vox-pop/ui/components/ui/button';

interface CallerVerifyCardProps {
    token: string;
}

type VerifyState =
    | { kind: 'loading' }
    | { kind: 'pending'; creatorHandle: string | null }
    | { kind: 'confirming'; creatorHandle: string | null }
    | { kind: 'verified'; creatorHandle: string | null }
    | { kind: 'expired' }
    | { kind: 'not_found' }
    | { kind: 'error'; message: string };

/**
 * Confirmation card for `/c/:token` — the link sent in the one-time
 * post-call verification SMS (`specs/future/atproto-first-replies.md` § 3.4).
 */
export function CallerVerifyCard({ token }: CallerVerifyCardProps) {
    const [state, setState] = useState<VerifyState>({ kind: 'loading' });

    useEffect(() => {
        let live = true;
        fetch(`${resolveBase()}/caller-verification/${encodeURIComponent(token)}`)
            .then(async (res) => {
                if (!live) return;
                if (res.status === 404) {
                    setState({ kind: 'not_found' });
                    return;
                }
                const json = (await res.json().catch(() => null)) as {
                    success?: boolean;
                    data?: { status: 'pending' | 'verified' | 'expired'; creatorHandle: string | null };
                } | null;
                if (!res.ok || !json?.success || !json.data) {
                    setState({ kind: 'error', message: 'Could not load this verification link.' });
                    return;
                }
                setState({ kind: json.data.status, creatorHandle: json.data.creatorHandle });
            })
            .catch(() => {
                if (live) setState({ kind: 'error', message: 'Could not load this verification link.' });
            });
        return () => {
            live = false;
        };
    }, [token]);

    const handleConfirm = useCallback(async () => {
        if (state.kind !== 'pending') return;
        setState({ kind: 'confirming', creatorHandle: state.creatorHandle });
        try {
            const res = await fetch(
                `${resolveBase()}/caller-verification/${encodeURIComponent(token)}/confirm`,
                { method: 'POST' },
            );
            if (res.status === 410) {
                setState({ kind: 'expired' });
                return;
            }
            if (!res.ok) {
                setState({ kind: 'error', message: 'Could not confirm right now. Try again in a moment.' });
                return;
            }
            setState({ kind: 'verified', creatorHandle: state.creatorHandle });
        } catch {
            setState({ kind: 'error', message: 'Could not confirm right now. Try again in a moment.' });
        }
    }, [state, token]);

    return (
        <div className="mx-auto flex max-w-md flex-col gap-4 px-5 py-16 text-center">
            {state.kind === 'loading' && (
                <p className="text-sm text-muted-foreground">Checking your link…</p>
            )}

            {(state.kind === 'pending' || state.kind === 'confirming') && (
                <>
                    <h1 className="text-2xl font-semibold tracking-tight">
                        Confirm your voice message
                    </h1>
                    <p className="text-sm text-muted-foreground">
                        Did you just leave a voice message
                        {state.creatorHandle ? ` for @${state.creatorHandle}` : ''} on Vox Pop?
                    </p>
                    <Button
                        type="button"
                        onClick={handleConfirm}
                        isLoading={state.kind === 'confirming'}
                    >
                        Yes, that was me
                    </Button>
                    <p className="text-xs text-muted-foreground">
                        If this wasn&rsquo;t you, you can ignore this page. The message stays
                        marked as unverified.
                    </p>
                </>
            )}

            {state.kind === 'verified' && (
                <>
                    <h1 className="text-2xl font-semibold tracking-tight">Confirmed</h1>
                    <p className="text-sm text-muted-foreground">
                        Your voice message
                        {state.creatorHandle ? ` for @${state.creatorHandle}` : ''} is now
                        verified under your number.
                    </p>
                    {state.creatorHandle && (
                        <p className="text-xs text-muted-foreground">
                            Have an atproto account? Reply with it next time on{' '}
                            <a
                                href={`/@${encodeURIComponent(state.creatorHandle)}`}
                                className="underline underline-offset-4"
                            >
                                @{state.creatorHandle}
                            </a>
                            .
                        </p>
                    )}
                </>
            )}

            {state.kind === 'expired' && (
                <>
                    <h1 className="text-2xl font-semibold tracking-tight">Link expired</h1>
                    <p className="text-sm text-muted-foreground">
                        This confirmation link has expired. You can still verify your number the
                        next time you reply on the web.
                    </p>
                </>
            )}

            {state.kind === 'not_found' && (
                <>
                    <h1 className="text-2xl font-semibold tracking-tight">Link not found</h1>
                    <p className="text-sm text-muted-foreground">
                        This confirmation link is not valid.
                    </p>
                </>
            )}

            {state.kind === 'error' && (
                <p role="alert" className="text-sm text-destructive">
                    {state.message}
                </p>
            )}
        </div>
    );
}
