'use client';

import { useEffect, useRef } from 'react';
import {
  EditorialNotice,
  EDITORIAL_NOTICE_ACTION_CLASS,
} from '@/components/public/EditorialNotice';

/**
 * Route-level error boundary for the public respondent app — the anonymous
 * capture flow's most important first impression. Without this, an uncaught
 * throw (serverProxy failure, BFF 500, hydration mismatch) renders Next's
 * unstyled default error screen.
 *
 * Styling mirrors `not-found.tsx` — editorial register (serif display, dot
 * ornament, warm-paper tokens), not the dashboard's Shadcn/sans treatment.
 *
 * Note this boundary only became reachable on the profile route once
 * `[handle]/page.tsx` stopped wrapping its data fetch in a catch-all that
 * redirected to `/` (which turned every backend failure into a 404).
 *
 * On mount we POST the error to /api/client-error, which forwards it to GCP
 * Error Reporting server-side.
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
    <EditorialNotice
      title="We dropped the call"
      action={
        <button onClick={() => reset()} className={EDITORIAL_NOTICE_ACTION_CLASS}>
          Try again
        </button>
      }
    >
      Something went wrong loading this page. It&apos;s on our end — try again in
      a moment.
    </EditorialNotice>
  );
}
