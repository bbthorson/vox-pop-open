import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Trimmed copy of apps/web's `cn`. The marketing static site only needs the
 * className merger — the date-fns-backed `formatDate`/`formatDuration` helpers
 * in apps/web's utils are app-only, so they're intentionally omitted here to
 * keep the static bundle (and its dependency surface) lean.
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
