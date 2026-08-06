/**
 * Brand constants for Vox Pop.
 *
 * Single source of truth for brand identity across the web app.
 * Used by server-side image generation (OG images) where CSS variables
 * can't be resolved, and as reference for other platforms.
 *
 * ## Color Authority
 *
 * The CSS variables in globals.css are the canonical color definitions.
 * The hex values below are precise conversions from those HSL values.
 * If globals.css changes, update these hex values to match.
 *
 * ## Cross-Platform Sync
 *
 * - **Cloud Functions** (videoService.ts): Maintains its own BRAND copy
 *   using FFmpeg `0x` format. Must be updated manually.
 */

// =============================================================================
// Colors
// =============================================================================

/**
 * Light-mode hex colors derived from globals.css HSL variables.
 *
 * These are used for OG images, which always render in dark mode
 * (dark background + light text) regardless of user preference.
 */
export const BRAND_COLORS = {
    /**
     * Primary coral — hsl(12 92% 58%).
     * This is the canonical brand coral used for OG images, mobile, and
     * cross-platform contexts. The `.theme-editorial` register on public
     * web pages uses a slightly deeper expression (hsl(12 86% 55%)) that
     * reads better against warm paper; it is the same brand color in a
     * different context, not a second brand.
     */
    primary: '#F65831',
    /** Dark background — hsl(224 71% 4%) */
    bgDark: '#0A0F1A',
    /** Light text — white */
    textLight: '#FFFFFF',
    /** Muted text — used for descriptions, secondary info */
    textMuted: '#999999',
    /** Subtle text — used for CTAs, tertiary info */
    textSubtle: '#666666',
    /** Border — connection lines, dividers on dark bg */
    border: '#333333',
    /** Border light — empty dot outlines on dark bg */
    borderLight: '#444444',
} as const;

// =============================================================================
// Fonts
// =============================================================================

/**
 * Font families used across the brand.
 *
 * Web: loaded from Google Fonts in the page <head>
 * OG images: loaded from public/fonts/ via the app's own asset store
 * Cloud Functions: bundled in functions/assets/fonts/
 *
 * ⚠️ `Rubik-Regular.ttf` under `public/fonts/` is a STATIC INSTANCE (wght=400)
 * of the variable Rubik, not the variable file its name suggests. The variable
 * original carries `fvar`/`gvar`/`avar`, and satori's opentype fork throws
 * parsing the axis table — which took down every OG card. If you ever refresh
 * that file from Google Fonts, instance it again:
 *
 *   fonttools varLib.instancer Rubik.ttf wght=400 --update-name-table
 *
 * Full glyph coverage is preserved (885 codepoints — Latin, Cyrillic, Greek,
 * Hebrew), so do NOT subset it: card text is user content and can be any
 * script. `functions/assets/fonts/Rubik.ttf` is deliberately untouched — FFmpeg
 * handles the variable file fine.
 */
export const BRAND_FONTS = {
    /** Heading font — used for titles, h1-h6 */
    heading: 'Arvo',
    /** Body font — used for all other text */
    body: 'Rubik',
    /** Public font file paths (relative to web app root) */
    files: {
        heading: '/fonts/Arvo-Bold.ttf',
        body: '/fonts/Rubik-Regular.ttf',
    },
} as const;

// =============================================================================
// Z-Index Layers
// =============================================================================

/**
 * Z-index layer system documented in CLAUDE.md.
 * Use these instead of hardcoded z-index values.
 */
export const Z_LAYERS = {
    /** Panels, base content overlays */
    panels: 10,
    /** Side overlays, slide-out panels */
    sideOverlay: 20,
    /** Sticky headers, mobile panes */
    stickyHeader: 30,
    /** Sidebars */
    sidebar: 40,
    /** Modals, dialogs, dropdowns, toasts */
    modal: 50,
} as const;
