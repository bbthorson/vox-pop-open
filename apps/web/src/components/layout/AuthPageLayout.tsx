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
 * so the pages stop hand-rolling their own `min-h-dvh` centered
 * chrome (which previously diverged per page).
 */
export default function AuthPageLayout({ children, size = 'compact' }: AuthPageLayoutProps) {
  // No skip link and no `id="main-content"` here. These pages render
  // inside AppLayout, which already supplies both: its skip link and its
  // `<main id="main-content" tabIndex={-1}>`. Copies here meant a second
  // "Skip to main content" link and a duplicate id, so the link's target
  // was whichever element the browser found first.
  //
  // `flex-1 min-h-0 flex flex-col` is LOAD-BEARING, not styling. This div
  // sits between AppLayout's `<main class="flex-1 min-h-0 flex flex-col">`
  // and FocusCard, which centers itself with `flex-grow` + `justify-center`.
  // As a bare block that claimed no height, it broke that chain twice over:
  // it didn't grow to fill `<main>`, and it isn't a flex container, so
  // FocusCard's `flex-grow` was inert. FocusCard collapsed to content
  // height, `justify-center` had no free space to distribute, and the login
  // card rendered top-aligned on desktop. Both halves are needed — `flex-1`
  // to take the height, `flex flex-col` to pass it on.
  return (
    <div data-testid="auth-page-layout" className="flex-1 min-h-0 flex flex-col">
      <FocusCard size={size}>{children}</FocusCard>
    </div>
  );
}
