import React from 'react';
import FocusCard from '@/components/layout/FocusCard';

interface AuthPageLayoutProps {
  children: React.ReactNode;
  size?: 'compact' | 'default';
}

/**
 * Shared minimalist shell for the public auth entry pages — `/login`,
 * and `/dev-login`. Both are classified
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
          continues from the content, not the top of the page).

          `flex-1 min-h-0 flex flex-col` is LOAD-BEARING, not styling. This div
          sits between AppLayout's `<main class="flex-1 min-h-0 flex flex-col">`
          and FocusCard, which centers itself with `flex-grow` + `justify-center`.
          As a bare block that claimed no height, it broke that chain twice over:
          it didn't grow to fill `<main>`, and it isn't a flex container, so
          FocusCard's `flex-grow` was inert. FocusCard collapsed to content
          height, `justify-center` had no free space to distribute, and the login
          card rendered top-aligned on desktop. Both halves are needed — `flex-1`
          to take the height, `flex flex-col` to pass it on. */}
      <div
        id="main-content"
        tabIndex={-1}
        className="outline-none flex-1 min-h-0 flex flex-col"
      >
        <FocusCard size={size}>{children}</FocusCard>
      </div>
    </>
  );
}
