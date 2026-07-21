/**
 * Mobile theme — matches the web app's design system.
 *
 * Hex values are precise conversions from web CSS HSL variables (globals.css).
 * If the web theme changes, update these to match.
 *
 * See also: apps/web/src/config/brand.ts (canonical brand reference) and
 * specs/design-system.md.
 *
 * NOTE: the consumer mobile app is intended to ship under its own brand name
 * (spec § 9 — TBD). Brand is a presentation/config layer: when the brand lands,
 * swap the palette here and the `name`/`scheme` in app.json. Do NOT rename the
 * `apps/mobile/` directory or the `@vox-pop/mobile` workspace for branding.
 *
 * Web CSS vars (HSL) → Hex:
 *   primary: 12 92% 58%      → #F65831 (coral)
 *   accent:  35 100% 50%     → #FF9500 (golden orange)
 *   foreground: 222 47% 11%  → #0F172A (dark blue-gray)
 *   muted-foreground: 215 16% 47% → #64748B
 *   background: 0 0% 100%    → #FFFFFF
 *   secondary: 30 20% 96%    → #F7F5F3 (warm off-white)
 *   border: 30 20% 90%       → #E8E2DC (warm gray)
 *   destructive: 0 84% 60%   → #EF4444
 *   success: 158 64% 42%     → #27AE60
 *   radius: 12
 *
 * Fonts: Arvo (headings), Rubik (body) on web.
 * On mobile we use system fonts but match weight/size hierarchy.
 */

export const colors = {
    primary: '#F65831',
    primaryLight: '#F88C6E',
    accent: '#FF9500',

    foreground: '#0F172A',
    mutedForeground: '#64748B',

    background: '#FFFFFF',
    secondary: '#F7F5F3',
    muted: '#F7F5F3',

    border: '#E8E2DC',
    borderLight: '#F0ECE8',

    destructive: '#EF4444',
    success: '#27AE60',
    successLight: '#ECFDF5',

    /** Light warm highlight for unread/selected states */
    highlight: '#FEF3EF',

    white: '#FFFFFF',
    black: '#0F172A',

    /** Overlay/scrim for modals and sheets */
    scrim: 'rgba(0,0,0,0.5)',
    shadow: '#000000',
} as const;

export const radius = {
    sm: 8,
    md: 12,
    lg: 16,
    xl: 20,
    full: 9999,
} as const;

export const spacing = {
    xs: 4,
    sm: 8,
    md: 16,
    lg: 24,
    xl: 32,
} as const;

export const fonts = {
    // Size scale
    xs: 12,
    sm: 14,
    md: 16,
    lg: 18,
    xl: 20,
    '2xl': 24,
    '3xl': 28,
    '4xl': 32,
} as const;

export const theme = { colors, radius, spacing, fonts } as const;
