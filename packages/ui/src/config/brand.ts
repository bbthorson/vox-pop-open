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
 * Hex conversions of the design tokens, for the surfaces that have no cascade
 * to read: OG images (rendered server-side by satori), the web manifest, and
 * browser `theme-color`.
 *
 * OG cards always render dark regardless of user preference, so they draw from
 * the DARK token set for anything sitting on the card ground — but a coral
 * *fill* under white text still needs the light-register coral, because white
 * on the dark-register coral is only 2.89. Hence the two coral entries: they
 * are one brand color in its two register expressions, not two brands.
 *
 * `brand.test.ts` asserts every derived value against `tokens.ts`, so these
 * cannot drift the way they did before (primary was one rounding step off, and
 * bgDark was left behind entirely when the dark background changed).
 */
export const BRAND_COLORS = {
    /**
     * Brand coral, light register — hsl(12 86% 44%).
     * Use as a FILL with `textLight` on it (4.95:1). This is the canonical
     * brand coral: the app icon tile, primary buttons, the manifest color.
     */
    primary: '#d13610',
    /**
     * Brand coral, dark register — hsl(14 88% 62%).
     * Use as TEXT on `bgDark` (6.49:1). The light coral as text on the dark
     * card measures 3.79 and fails AA, which is what this exists to avoid.
     */
    primaryOnDark: '#f37149',
    /** Dark background — hsl(24 14% 7%) */
    bgDark: '#14110f',
    /** Light text — white */
    textLight: '#FFFFFF',
    /** Muted text — used for descriptions, secondary info */
    textMuted: '#999999',
    /** Subtle text — used for CTAs, tertiary info */
    textSubtle: '#8c8c8c',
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
 * Web: self-hosted. apps/web uses next/font (plus public/fonts/fallback-fonts.css
 *   for the pages outside the root layout), apps/public and apps/embed use
 *   @fontsource. No surface loads fonts from Google at runtime.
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
