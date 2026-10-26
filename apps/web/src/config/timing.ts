/**
 * Timing constants used throughout the app.
 * Centralizes magic numbers for debounce, cache, and animation values.
 */

export const TIMING = {
    /** Auto-save debounce for notes fields (ms) */
    NOTES_DEBOUNCE: 1000,

    /** Toast auto-close reset delay (ms) */
    TOAST_RESET: 2000,

    /** React Query staleTime defaults (ms) */
    STALE_TIME: {
        /** People/contacts data */
        PEOPLE: 60_000,
        /** Lightweight people list (enriched repliers only) */
        PEOPLE_LIST: 300_000,
        /** Per-person reply data (loaded on selection) */
        PERSON_REPLIES: 120_000,
        /** A person's own public prompts (Relationships drill-in) */
        PERSON_PROMPTS: 120_000,
        /** CRM notes per contact */
        CRM_NOTES: 60_000,
        /** Replies prefetch */
        REPLIES_PREFETCH: 30_000,
        /** Default for most queries */
        DEFAULT: 60_000,
        /** Search results */
        SEARCH: 30_000,
    },

    /** Search input debounce (ms) */
    SEARCH_DEBOUNCE: 300,

    /** Auth popup closed detection interval (ms) */
    POPUP_CLOSED_POLL: 1000,

    /** Two-dots loading → ready phase transition (ms) — matches voxpop-rotary CSS animation (2.4s) */
    DOTS_PHASE_TRANSITION: 2400,

    /** List item stagger animation */
    ANIMATION: {
        /** Delay per item (ms) */
        STAGGER_STEP: 30,
        /** Maximum stagger delay cap (ms) */
        STAGGER_MAX: 600,
        /** Mobile list↔detail pane slide duration (ms) */
        PANE_SLIDE_MS: 220,
    },

    /** Touch-gesture thresholds (mobile list↔detail swipe-back) */
    GESTURE: {
        /** Min horizontal drag distance to commit a swipe-back dismiss (px) */
        SWIPE_DISMISS_PX: 96,
        /** Min horizontal fling velocity to commit a dismiss (px/s) */
        SWIPE_DISMISS_VELOCITY: 400,
    },
} as const;
