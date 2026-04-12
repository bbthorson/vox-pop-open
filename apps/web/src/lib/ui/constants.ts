/**
 * UI Constants
 * Central location for animation timings, easing functions, spacing, and z-index levels
 */

export const ANIMATION = {
    // Duration in milliseconds
    DURATION: {
        INSTANT: 100,
        FAST: 200,
        NORMAL: 300,
        SLOW: 500,
        SLOWER: 700,
    },
    // Easing functions
    EASING: {
        DEFAULT: 'cubic-bezier(0.4, 0, 0.2, 1)',
        IN: 'cubic-bezier(0.4, 0, 1, 1)',
        OUT: 'cubic-bezier(0, 0, 0.2, 1)',
        IN_OUT: 'cubic-bezier(0.4, 0, 0.2, 1)',
        SPRING: 'cubic-bezier(0.68, -0.55, 0.265, 1.55)',
    },
} as const;

export const SPACING = {
    XS: '0.25rem', // 4px
    SM: '0.5rem',  // 8px
    MD: '1rem',    // 16px
    LG: '1.5rem',  // 24px
    XL: '2rem',    // 32px
    '2XL': '3rem', // 48px
    '3XL': '4rem', // 64px
} as const;

export const Z_INDEX = {
    DROPDOWN: 1000,
    STICKY: 1020,
    FIXED: 1030,
    MODAL_BACKDROP: 1040,
    MODAL: 1050,
    POPOVER: 1060,
    TOOLTIP: 1070,
    TOAST: 1080,
} as const;

export const BREAKPOINTS = {
    SM: '640px',
    MD: '768px',
    LG: '1024px',
    XL: '1280px',
    '2XL': '1536px',
} as const;

export const KEYBOARD_SHORTCUTS = {
    SEARCH_FOCUS: '/',
    ESCAPE: 'Escape',
    ENTER: 'Enter',
    SPACE: ' ',
    ARROW_UP: 'ArrowUp',
    ARROW_DOWN: 'ArrowDown',
    ARROW_LEFT: 'ArrowLeft',
    ARROW_RIGHT: 'ArrowRight',
} as const;
