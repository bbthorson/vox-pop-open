'use client';

import { useEffect, useRef } from 'react';
import { Button } from '@vox-pop/ui/components/ui/button';
import { AlertTriangle } from 'lucide-react';

/**
 * Route-level error boundary for the public respondent app — the anonymous
 * capture flow's most important first impression. Without this, an uncaught
 * throw (serverProxy failure, core-api 500, hydration mismatch) renders Next's
 * unstyled default error screen.
 *
 * Styling mirrors `not-found.tsx`. On mount we POST the error to
 * /api/client-error, which forwards it to GCP Error Reporting server-side.
 */
export default function PublicError({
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

  return (
    <div className="flex flex-col items-center justify-center min-h-[50vh] text-center px-4">
      <div className="h-16 w-16 rounded-full bg-muted flex items-center justify-center mb-6">
        <AlertTriangle className="h-8 w-8 text-muted-foreground" />
      </div>
      <h1 className="text-2xl font-bold mb-2">Something went wrong</h1>
      <p className="text-muted-foreground mb-6 max-w-sm">
        We couldn&apos;t load this page. Please try again in a moment.
      </p>
      <Button onClick={() => reset()}>Try again</Button>
    </div>
  );
}
