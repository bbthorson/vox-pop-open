import React from 'react';
import FocusCard from '@/components/layout/FocusCard';

interface AuthPageLayoutProps {
  children: React.ReactNode;
  size?: 'compact' | 'default';
}

/**
 * Shared minimalist shell for the public auth entry pages — `/login`,
 * `/dev-login`, and `/complete-atproto-login`. All three are classified
 * `isLogin` by `useLayoutVariant`, so `AppLayout` pins them to a single
 * viewport (h-dvh, no footer). This wrapper supplies the centered `FocusCard`
 * + skip link so the pages stop hand-rolling their own `min-h-dvh` centered
 * chrome (which previously diverged per page).
 */
export default function AuthPageLayout({ children, size = 'compact' }: AuthPageLayoutProps) {
  return (
    <>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only absolute left-2 top-2 z-50 bg-background text-foreground p-2 rounded shadow"
      >
        Skip to main content
      </a>
      {/* tabIndex=-1 makes the skip-link target programmatically focusable, so
          activating "Skip to main content" moves focus here (and the next Tab
          continues from the content, not the top of the page). */}
      <div id="main-content" tabIndex={-1} className="outline-none">
        <FocusCard size={size}>{children}</FocusCard>
      </div>
    </>
  );
}
