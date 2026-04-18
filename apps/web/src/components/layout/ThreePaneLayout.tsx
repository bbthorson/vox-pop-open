'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';
import { useMediaQuery } from '@/hooks/use-media-query';

interface ThreePaneLayoutProps {
  leftPane: React.ReactNode;
  middlePane: React.ReactNode;
  rightPane: React.ReactNode;
  activeMobilePane?: 'left' | 'middle' | 'right';
  className?: string;
}

export function ThreePaneLayout({
  leftPane,
  middlePane,
  rightPane,
  activeMobilePane = 'left',
  className
}: ThreePaneLayoutProps) {
  const isDesktop = useMediaQuery('(min-width: 1024px)');

  return (
    <div className={cn("flex w-full h-full overflow-hidden relative", className)}>
      {/* Pane 1: Left — always mounted on tablet+, conditionally on mobile */}
      {(isDesktop || activeMobilePane === 'left') && (
        <div
          className={cn(
            "flex-col border-r border-border bg-background h-full",
            "w-full md:w-[280px] lg:w-[300px] xl:w-[320px] flex-shrink-0",
            activeMobilePane === 'left' ? "flex absolute inset-0 z-30 md:static md:flex" : "hidden md:flex"
          )}
        >
          {leftPane}
        </div>
      )}

      {/* Pane 2: Middle — always mounted on tablet+, conditionally on mobile.
          Uses surface-raised so the three-pane reads cool-sunken → raised →
          cool-sunken across the row, guiding the eye to the active list. */}
      {(isDesktop || activeMobilePane === 'middle' || activeMobilePane === 'left') && (
        <div
          className={cn(
            "flex-col border-r border-border bg-surface-raised h-full",
            "w-full md:flex-1 lg:w-[380px] xl:w-[420px] lg:flex-none",
            activeMobilePane === 'middle' ? "flex absolute inset-0 z-30 md:static md:flex" : "hidden md:flex"
          )}
        >
          {middlePane}
        </div>
      )}

      {/* Pane 3: Right — always mounted on desktop, conditionally otherwise */}
      {(isDesktop || activeMobilePane === 'right') && (
        <div
          className={cn(
            "flex-col bg-background h-full",
            "w-full lg:flex-1",
            "md:absolute md:inset-0 md:z-40 lg:static",
            activeMobilePane === 'right' ? "flex absolute inset-0 z-30 md:flex" : "hidden lg:flex"
          )}
        >
          {rightPane}
        </div>
      )}
    </div>
  );
}
