/**
 * The app header's layout contract — one geometry, two implementations.
 *
 * Vox Pop renders its top bar from two different components, and it has to:
 * apps/web's `AppHeader` is a Next client component (next/link, next/image,
 * usePathname, the settings/close affordances), while apps/public's
 * `SiteHeader` is rendered from Astro with plain `<a>`/`<img>` and a marketing
 * nav. Neither can import the other, so the only thing that can actually be
 * shared is the *geometry*: the class strings that decide the bar's height,
 * rule, gutters, measure, and the three clusters inside it.
 *
 * Before this module those strings were typed out twice and had already
 * drifted — the two bars disagreed on the border alpha (`border-border` vs the
 * design system's `border-border/50`), on whether the row was capped to a
 * measure at all (apps/web was edge-to-edge at every width), on `shrink-0`
 * (only apps/public had it, and only apps/public had the `h-dvh` shell that
 * made its absence visible), and on the brand lockup (mark + wordmark on one,
 * bare wordmark on the other, in a different family). That is invisible in
 * review: each file reads fine on its own.
 *
 * So: both headers compose these constants and nothing else. A geometry change
 * lands in one place and both bars move together; a divergence has to be
 * written as a new named token here, where it's a deliberate, documented
 * choice rather than an accident.
 *
 * Purge note — apps/web's Tailwind scans `packages/ui/src/**`, apps/public's
 * scans `packages/ui/dist/**`. Both regex-grep for class names, so every
 * utility below must stay a complete literal string. Never build one by
 * interpolation.
 */

/**
 * The `<header>` element itself: the rule, the ground, and the promise that it
 * will not be squeezed.
 *
 * `shrink-0` is load-bearing on both surfaces, not just the one that noticed:
 * apps/public's prompt pages sit in an `h-dvh` flex column, and apps/web pins
 * login to `h-dvh` the same way. In both, a shrinkable header steals its own
 * pixels to make room for the content below it.
 *
 * `relative` anchors the marketing mobile menu (and apps/web's centered slot).
 * `border-border/50` is the design system's subtle-border rule (§ Visual
 * Principles); apps/web was on the full-strength `border-border`.
 */
export const APP_HEADER_BAR =
    'relative shrink-0 w-full border-b border-border/50 bg-background';

/**
 * Bar height. `h-14` (56px) on mobile, `h-16` (64px) from `md` up.
 */
export const APP_HEADER_HEIGHT = 'h-14 md:h-16';

/**
 * Height for the reply-capture surface, which stays 56px at every width.
 *
 * The one sanctioned deviation from `APP_HEADER_HEIGHT`. Prompt pages live in
 * a one-viewport (`h-dvh`, `overflow-hidden`) shell whose budget — down to the
 * record dot's diameter — was measured against a 56px bar (see the dot-sizing
 * note in PublicPrompt.tsx). Growing to 64px at `md` takes 8px straight out of
 * the dots and would mean re-measuring that layout.
 */
export const APP_HEADER_HEIGHT_COMPACT = 'h-14';

/**
 * The row inside the bar. Holds the three clusters (left / centre / right) and
 * centres itself within whatever measure `APP_HEADER_MEASURE` supplies.
 *
 * `h-full` rather than a height of its own, so the row can never disagree with
 * the bar about how tall the header is.
 */
export const APP_HEADER_ROW =
    'mx-auto w-full h-full flex items-center justify-between gap-2';

/**
 * Measure + gutters for the row. Pair exactly one of these with
 * `APP_HEADER_ROW`.
 *
 * - `full`      — no cap. The dashboard bar lives in the column beside the
 *                 sidebar and is meant to span it edge to edge; the density
 *                 principle ("use full screen width") is about this surface.
 * - `wide`      — 80rem, matching the marketing `Container size="lg"`, so the
 *                 wordmark lines up with the content beneath it. Also the
 *                 right cap for apps/web's focus pages, whose content is a
 *                 centred card.
 * - `editorial` — 72rem, the editorial column the capture surface's prompt and
 *                 profile content already sits in.
 */
export const APP_HEADER_MEASURE = {
    full: 'max-w-none px-4 md:px-6',
    wide: 'max-w-7xl px-4 md:px-6',
    editorial: 'max-w-editorial px-6',
} as const;

export type AppHeaderMeasure = keyof typeof APP_HEADER_MEASURE;

/**
 * Left cluster — brand lockup, then whatever the surface puts beside it (a
 * page title on apps/web, the nav on marketing).
 *
 * `min-w-0` so a long title truncates instead of shoving the right cluster off
 * the bar.
 */
export const APP_HEADER_LEFT = 'flex items-center gap-4 min-w-0';

/** Right cluster — actions. Never shrinks; the left cluster gives first. */
export const APP_HEADER_RIGHT = 'flex items-center gap-2 shrink-0';

/**
 * Brand lockup — the mark and the wordmark, in that order, on both surfaces.
 *
 * The link element differs (next/link vs `<a>`) and so does the image element
 * (next/image vs `<img>`), so this is three class strings rather than a
 * component. The markup they go on is the same shape everywhere:
 *
 *     <Link className={APP_HEADER_BRAND}>
 *       <img className={APP_HEADER_BRAND_MARK} src="/favicon.svg" … />
 *       <span className={APP_HEADER_BRAND_WORDMARK}>{APP_CONFIG.NAME}</span>
 *     </Link>
 *
 * Both apps serve the mark at `/favicon.svg`.
 */
export const APP_HEADER_BRAND = 'flex items-center gap-2';

/** 32px mark. The two dots' size ratio and gap are brand-load-bearing — scale the whole SVG, never restyle it here. */
export const APP_HEADER_BRAND_MARK = 'h-8 w-8 shrink-0';

/** Wordmark. Arvo (`font-heading`) — apps/web was rendering it in Rubik. */
export const APP_HEADER_BRAND_WORDMARK = 'font-heading font-bold text-lg';
