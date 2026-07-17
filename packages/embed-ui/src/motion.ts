/**
 * Shared Framer Motion presets for the dot family (ListenDot, ReplyDot, and
 * apps/web's RecordingContent) and other phase-based UIs.
 *
 * Canonical home: these prop bundles were previously inlined in each dot
 * component (and duplicated in apps/web/src/lib/motion-presets.ts). Centralised
 * here so the motion vocabulary stays consistent across apps/web + apps/embed
 * and updates propagate everywhere. apps/web re-exports these from
 * `@/lib/motion-presets` so its own consumers keep a stable local path.
 *
 * Each export is a bundle of motion props meant to be spread onto a
 * `motion.*` element (e.g. `<motion.div {...phaseTransition} />`), not a
 * Variants map.
 */

/** Standard phase swap — fade + slight scale, used inside AnimatePresence. */
export const phaseTransition = {
    initial: { opacity: 0, scale: 0.9 },
    animate: { opacity: 1, scale: 1 },
    exit: { opacity: 0, scale: 0.9 },
} as const;

/** Mic icon idle breathing — gentle vertical bob. */
export const micBreathing = {
    animate: { y: [0, -3, 0] as number[] },
    transition: { duration: 2, repeat: Infinity, ease: 'easeInOut' as const },
};

/** Primary action button (large, prominent) — e.g. idle mic, main play. */
export const buttonScalePrimary = {
    whileHover: { scale: 1.1 },
    whileTap: { scale: 0.9 },
} as const;

/** Secondary action button (smaller, supporting) — e.g. stop, discard, re-record. */
export const buttonScaleSecondary = {
    whileHover: { scale: 1.05 },
    whileTap: { scale: 0.95 },
} as const;

/**
 * Icon cross-swap inside AnimatePresence — quick scale + fade for trading one
 * glyph for another in place (e.g. ListenDot's play ↔ pause). Shorter and
 * tighter than `phaseTransition` since it's a same-spot glyph swap, not a
 * whole-phase change.
 */
export const iconSwap = {
    initial: { scale: 0.8, opacity: 0 },
    animate: { scale: 1, opacity: 1 },
    exit: { scale: 0.8, opacity: 0 },
    transition: { duration: 0.15 },
} as const;

/**
 * Capture sweep — the live-recording counterpart to ListenDot's playback sweep,
 * spread onto `CaptureSweep`'s rotating wedge.
 *
 * Playback's sweep is *determinate*: it maps `currentTime / duration` onto a
 * filling conic wedge, so the fill angle IS the progress. Capture has no known
 * duration — a take ends when the speaker stops — so there is no fraction to
 * fill. The wedge therefore rotates at a constant rate instead: same circular
 * clock vocabulary, but indeterminate, which is the honest reading. Rotation
 * carries "live"; the opacity breath keeps it from reading as a stalled
 * spinner.
 */
export const captureSweep = {
    // Explicit `[0, 360]` keyframes, not a bare `360`: a bare target animates
    // from the element's CURRENT rotation, so a re-render mid-spin retargets to
    // "wherever we are → 360" over the full duration and the rate visibly
    // stutters. Keyframes pin every cycle to the same 0→360 sweep.
    animate: { rotate: [0, 360], opacity: [0.55, 1, 0.55] as number[] },
    transition: {
        rotate: { duration: 2.4, repeat: Infinity, ease: 'linear' as const },
        opacity: { duration: 1.6, repeat: Infinity, ease: 'easeInOut' as const },
    },
};
