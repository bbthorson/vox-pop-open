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

// Pane depth — determines slide direction on mobile. Going deeper (higher
// depth) slides the incoming pane in from the right; going shallower slides
// it in from the left. Mobile only — tablet/desktop render side-by-side.
const PANE_DEPTH = { left: 0, middle: 1, right: 2 } as const;

const SLIDE_IN_RIGHT = 'animate-in slide-in-from-right duration-200 ease-[cubic-bezier(0.4,0,0.2,1)]';
const SLIDE_IN_LEFT = 'animate-in slide-in-from-left duration-200 ease-[cubic-bezier(0.4,0,0.2,1)]';

export function ThreePaneLayout({
  leftPane,
  middlePane,
  rightPane,
  activeMobilePane = 'left',
  className,
}: ThreePaneLayoutProps) {
  const isDesktop = useMediaQuery('(min-width: 1024px)');

  // Track the previous active pane so we can compute slide direction on
  // change. Default to the same pane so the initial render doesn't animate.
  const prevActiveRef = React.useRef(activeMobilePane);
  const currentDepth = PANE_DEPTH[activeMobilePane];
  const prevDepth = PANE_DEPTH[prevActiveRef.current];
  const slideClass =
    currentDepth === prevDepth
      ? ''
      : currentDepth > prevDepth
        ? SLIDE_IN_RIGHT
        : SLIDE_IN_LEFT;

  React.useEffect(() => {
    prevActiveRef.current = activeMobilePane;
  }, [activeMobilePane]);

  return (
    <div className={cn('flex w-full h-full overflow-hidden relative', className)}>
      {/* Pane 1: Left — always mounted on tablet+, conditionally on mobile. */}
      {(isDesktop || activeMobilePane === 'left') && (
        <div
          className={cn(
            'flex-col border-r border-border bg-background h-full',
            'w-full md:w-[280px] lg:w-[300px] xl:w-[320px] flex-shrink-0',
            activeMobilePane === 'left'
              ? `flex absolute inset-0 z-30 md:static md:flex ${slideClass} md:animate-none`
              : 'hidden md:flex'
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
            'flex-col border-r border-border bg-surface-raised h-full',
            'w-full md:flex-1 lg:w-[380px] xl:w-[420px] lg:flex-none',
            activeMobilePane === 'middle'
              ? `flex absolute inset-0 z-30 md:static md:flex ${slideClass} md:animate-none`
              : 'hidden md:flex'
          )}
        >
          {middlePane}
        </div>
      )}

      {/* Pane 3: Right — always mounted on desktop, conditionally otherwise. */}
      {(isDesktop || activeMobilePane === 'right') && (
        <div
          className={cn(
            'flex-col bg-background h-full',
            'w-full lg:flex-1',
            'md:absolute md:inset-0 md:z-40 lg:static',
            activeMobilePane === 'right'
              ? `flex absolute inset-0 z-30 md:flex ${slideClass} lg:animate-none`
              : 'hidden lg:flex'
          )}
        >
          {rightPane}
        </div>
      )}
    </div>
  );
}
