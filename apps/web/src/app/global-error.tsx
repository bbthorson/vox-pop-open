'use client';

import React, { useEffect, useRef } from 'react';

/**
 * Global error boundary — replaces the entire <html> when an unhandled error
 * occurs outside a route-level error boundary. Since the root layout (and its
 * stylesheet) are NOT rendered, all styling must be inline.
 *
 * Brand treatment matches public/404.html and public/offline.html:
 * two-dots motif, Arvo + Rubik fonts, CSS-variable colors with dark mode.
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
                <link rel="preconnect" href="https://fonts.googleapis.com" />
                <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
                {/* eslint-disable-next-line @next/next/no-page-custom-font */}
                <link
                    href="https://fonts.googleapis.com/css2?family=Arvo:wght@400;700&family=Rubik:wght@300;400;500;700&display=swap"
                    rel="stylesheet"
                />
                <style dangerouslySetInnerHTML={{ __html: `
                    :root {
                        --background: 0 0% 100%;
                        --foreground: 222 47% 11%;
                        --muted-foreground: 215.4 16.3% 46.9%;
                        --primary: 12 92% 58%;
                        --border: 30 20% 90%;
                        --card: 0 0% 100%;
                    }
                    @media (prefers-color-scheme: dark) {
                        :root {
                            --background: 224 71% 4%;
                            --foreground: 210 40% 98%;
                            --muted-foreground: 215 20.2% 65.1%;
                            --primary: 14 90% 62%;
                            --border: 220 25% 18%;
                            --card: 224 71% 4%;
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
                        width: 3rem;
                        height: 3rem;
                        border-radius: 50%;
                        border: 2px solid hsl(var(--border));
                        background: hsl(var(--card));
                    }
                    .dot--filled {
                        border-color: hsl(var(--primary) / 0.4);
                        background: hsl(var(--primary) / 0.08);
                        animation: pulse 3s ease-in-out infinite;
                    }
                    @keyframes pulse {
                        0%, 100% { transform: scale(1); opacity: 1; }
                        50% { transform: scale(1.06); opacity: 0.8; }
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
                        color: white;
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
