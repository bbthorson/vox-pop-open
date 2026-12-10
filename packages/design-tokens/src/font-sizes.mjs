/**
 * The names of the font sizes the Tailwind preset adds to the scale
 * (`fontSize` in `tailwind-preset.ts`), for the `cn` helpers.
 *
 * Why the helpers need them: `tailwind-merge` only knows Tailwind's own sizes.
 * Given `text-display text-ink-strong` it reads `text-display` as a colour,
 * decides the two conflict, and keeps the last, so the heading silently loses
 * its size. Each package that merges classes (`@vox-pop/ui`, `@vox-pop/brand-ui`,
 * apps/public) extends `twMerge` with this list.
 *
 * Build-free `.mjs`, like `classes.mjs` and for the same reason: ui and
 * brand-ui compile during `npm ci`, before this package's `dist` exists.
 * The values stay in the preset; `tokens.lockstep.test.mjs` asserts the two
 * name lists match.
 */
export const FONT_SIZE_NAMES = ['2xs', 'display', 'display-hero', 'display-hero-long', 'display-compact', 'title'];
