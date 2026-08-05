'use client';

import { useMediaQuery } from './use-media-query';

/**
 * Returns true when viewport is below the MD breakpoint (768px).
 * Thin wrapper around useMediaQuery for convenience.
 */
export function useIsMobile() {
  return useMediaQuery('(max-width: 767px)');
}
