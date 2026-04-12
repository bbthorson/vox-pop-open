/**
 * Shared Framer Motion animation presets.
 *
 * These are the recurring motion patterns used across dot components,
 * auth flows, and phase-based UIs. Centralised here so visual rhythm
 * stays consistent and updates propagate everywhere.
 */

/** Standard phase swap — fade + slight scale, used inside AnimatePresence */
export const phaseTransition = {
    initial: { opacity: 0, scale: 0.9 },
    animate: { opacity: 1, scale: 1 },
    exit: { opacity: 0, scale: 0.9 },
} as const;

/** Mic icon idle breathing — gentle vertical bob */
export const micBreathing = {
    animate: { y: [0, -3, 0] as number[] },
    transition: { duration: 2, repeat: Infinity, ease: 'easeInOut' as const },
};

/** Primary action button (large, prominent) — e.g. idle mic, main play */
export const buttonScalePrimary = {
    whileHover: { scale: 1.1 },
    whileTap: { scale: 0.9 },
} as const;

/** Secondary action button (smaller, supporting) — e.g. stop, discard, re-record */
export const buttonScaleSecondary = {
    whileHover: { scale: 1.05 },
    whileTap: { scale: 0.95 },
} as const;
