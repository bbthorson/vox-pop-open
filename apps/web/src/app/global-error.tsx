'use client';

import React, { useEffect, useRef } from 'react';

/**
 * Global error boundary — replaces the entire <html> when an unhandled error
 * occurs outside a route-level error boundary. Since the root layout (and its
 * stylesheet) are NOT rendered, all styling must be inline.
 *
 * Brand treatment matches public/404.html and public/offline.html:
 * the two-dots mark (a filled listen dot beside a smaller coral ring), Arvo +
 * Rubik fonts, and the workspace token values copied in with dark mode.
 */
export default function GlobalError({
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

        // Report to GCP Error Reporting via the server-side sink. Fire-and-forget.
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
        <html lang="en">
            <head>
                <meta charSet="UTF-8" />
                <meta name="viewport" content="width=device-width, initial-scale=1.0" />
                <title>Something Went Wrong – Vox Pop</title>
                {/* Self-hosted (public/fonts/fallback-fonts.css): this page
                    renders outside the root layout, so it can't use next/font,
                    and it no longer calls Google Fonts. */}
                {/* eslint-disable-next-line @next/next/no-css-tags */}
                <link rel="stylesheet" href="/fonts/fallback-fonts.css" />
                <style dangerouslySetInnerHTML={{ __html: `
                    /* Copied from packages/design-tokens/src/tokens.css (this page loads no
                       stylesheet). Keep in step with it: workspace light, then dark. */
                    :root {
                        --background: 36 30% 99%;
                        --foreground: 20 20% 14%;
                        --muted-foreground: 25 12% 38%;
                        --primary: 12 86% 44%;
                        --primary-foreground: 0 0% 100%;
                        --border: 28 22% 88%;
                        --card: 0 0% 100%;
                    }
                    @media (prefers-color-scheme: dark) {
                        :root {
                            --background: 24 14% 7%;
                            --foreground: 32 28% 92%;
                            --muted-foreground: 32 14% 65%;
                            --primary: 14 88% 62%;
                            --primary-foreground: 0 0% 10%;
                            --border: 24 14% 20%;
                            --card: 24 14% 10%;
                        }
                    }
                    body {
                        background-color: hsl(var(--background));
                        color: hsl(var(--foreground));
                        font-family: 'Rubik', sans-serif;
                        margin: 0;
                        padding: 0;
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        height: 100dvh;
                        text-align: center;
                    }
                    .container {
                        padding: 2rem;
                        display: flex;
                        flex-direction: column;
                        align-items: center;
                    }
                    .dots {
                        display: flex;
                        align-items: center;
                        gap: 1.5rem;
                        margin-bottom: 2rem;
                    }
                    .dot {
                        width: 2.5rem;
                        height: 2.5rem;
                        border-radius: 50%;
                        border: 3px solid hsl(var(--primary));
                        box-sizing: border-box;
                    }
                    .dot--filled {
                        width: 3rem;
                        height: 3rem;
                        border: none;
                        background: hsl(var(--primary));
                    }
                    h1 {
                        font-family: 'Arvo', serif;
                        font-size: 1.5rem;
                        margin: 0 0 0.5rem;
                    }
                    p {
                        line-height: 1.6;
                        color: hsl(var(--muted-foreground));
                        max-width: 360px;
                        margin: 0 auto 2rem;
                        font-size: 0.9375rem;
                    }
                    .btn {
                        display: inline-block;
                        padding: 0.75rem 1.5rem;
                        background-color: hsl(var(--primary));
                        color: hsl(var(--primary-foreground));
                        text-decoration: none;
                        border-radius: 0.75rem;
                        border: none;
                        cursor: pointer;
                        font-weight: 500;
                        font-size: 0.9375rem;
                        font-family: 'Rubik', sans-serif;
                        transition: opacity 0.2s;
                    }
                    .btn:hover { opacity: 0.9; }
                ` }} />
            </head>
            <body>
                <div className="container">
                    <div className="dots">
                        <div className="dot dot--filled" />
                        <div className="dot" />
                    </div>
                    <h1>Something Went Wrong</h1>
                    <p>
                        {isChunkError
                            ? 'A new version of the application is available. Please reload to update.'
                            : error.message || 'An unexpected error occurred.'}
                    </p>
                    <button
                        className="btn"
                        onClick={() => {
                            if (isChunkError) {
                                window.location.reload();
                            } else {
                                reset();
                            }
                        }}
                    >
                        {isChunkError ? 'Reload Page' : 'Try Again'}
                    </button>
                </div>
            </body>
        </html>
    );
}
