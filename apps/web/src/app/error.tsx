'use client';

import { useEffect, useRef } from 'react';
import { Button } from '@vox-pop/ui/components/ui/button';

export default function Error({
    error,
    reset,
}: {
    error: Error & { digest?: string };
    reset: () => void;
}) {
    // Guard against double-reporting the same error instance (React StrictMode
    // dev double-invoke, or a re-render before the dep identity changes).
    const reportedRef = useRef<Error | null>(null);

    useEffect(() => {
        if (reportedRef.current === error) return;
        reportedRef.current = error;

        if (process.env.NODE_ENV !== 'production') console.error(error);
        // Report to GCP Error Reporting via the server-side sink — browsers
        // can't write to Cloud Logging directly. Fire-and-forget; reporting
        // must never block or break the error UI.
        void fetch('/api/client-error', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: error.message || 'Unknown client error',
                stack: error.stack,
                digest: error.digest,
                url: typeof window !== 'undefined' ? window.location.href : undefined,
            }),
            keepalive: true,
        }).catch(() => {});
    }, [error]);

    const isChunkError =
        error.message.toLowerCase().includes('loading chunk') ||
        error.message.toLowerCase().includes('undefined is not a function');

    return (
        <div className="flex min-h-[50vh] flex-col items-center justify-center p-4 text-center space-y-4">
            <h2 className="text-2xl font-bold">Something went wrong!</h2>
            <p className="text-muted-foreground max-w-md">
                {isChunkError
                    ? 'A new version of the application is available. Please reload to update.'
                    : 'An unexpected error occurred. Please try again.'}
            </p>
            <Button
                onClick={() => {
                    if (isChunkError) {
                        window.location.reload();
                    } else {
                        reset();
                    }
                }}
            >
                {isChunkError ? 'Reload Page' : 'Try again'}
            </Button>
            {/* The only identifying detail this screen can safely show.
                Next.js redacts a server error's `message` in production and
                replaces it with this hash, which is also what the server log
                line carries — so it is the one string that ties what a user is
                looking at to the underlying error.

                It is on screen rather than console-only on purpose: a tester on
                a phone has no console, and "something went wrong" with nothing
                to quote is unreportable. Correlate with `wrangler tail
                vox-pop-inbox` (apps/web is a Worker) or the `/api/client-error`
                sink the effect above posts to. */}
            {error.digest && (
                <p className="text-2xs text-muted-foreground">
                    Reference: <code className="font-mono">{error.digest}</code>
                </p>
            )}
        </div>
    );
}
