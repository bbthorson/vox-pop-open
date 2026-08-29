/**
 * Pure helpers for `generate-theme.mjs`.
 *
 * They live in their own leaf module for one reason: `generate-theme.mjs` writes
 * files at module scope, so importing it to test anything runs the generator.
 * These two functions are where the generator can be subtly, silently wrong —
 * a colour that is off by a rounding step, or a token name that kebab-cases to
 * a variable nothing references — so they're the part worth a test.
 */

/**
 * camelCase token key -> kebab-case CSS custom property name.
 *
 * `mutedForeground` -> `muted-foreground`, matching the `--muted-foreground`
 * variable that `text-muted-foreground` reads.
 */
export const cssVar = (key) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** `<hue> <sat>% <lightness>%` — how design tokens store a colour. */
const HSL_FRAGMENT = /^([\d.]+)\s+([\d.]+)%\s+([\d.]+)%$/;

/**
 * Is this token value a colour?
 *
 * Asked of the value rather than looked up in a list of names. `design-tokens`
 * carries a few tokens that are not colours — `radius` and `radiusPlate` are
 * lengths, `shadowEditorial` is a multi-stop shadow with `hsl()` already inside
 * it — and they must reach `tokens.css` verbatim while staying out of the hex
 * palette in `theme.generated.ts`.
 *
 * This used to be a hardcoded `NON_COLOR` name set in the generator, which is a
 * list somebody has to remember to extend. Nobody did: `radiusPlate` arrived
 * with the editorial register (#919) and the generator has thrown on every run
 * since — taking CI's `theme:check` step with it, silently, because no mobile
 * change came along to surface it. Classifying by shape removes the manual step
 * that failed, and a genuinely malformed colour still throws in
 * {@link hslFragmentToHex} rather than being quietly skipped.
 */
export const isColorToken = (value) => typeof value === 'string' && HSL_FRAGMENT.test(value.trim());

/**
 * `12 92% 58%` -> `#f65931`. Mirrors the CSS `hsl(var(--token))` consumption, so
 * the JS palette in `theme.generated.ts` renders the same colour the stylesheet
 * does. Design tokens are stored as bare HSL fragments (no `hsl()` wrapper) so
 * they can be composed into `hsl(var(--x) / <alpha>)`.
 *
 * @throws if the fragment isn't `<hue> <sat>% <lightness>%` — a malformed token
 *   should fail the build, not silently emit `#000000`.
 */
export function hslFragmentToHex(fragment) {
    const match = fragment.trim().match(HSL_FRAGMENT);
    if (!match) throw new Error(`Unparseable HSL fragment: "${fragment}"`);

    const h = Number(match[1]) / 360;
    const s = Number(match[2]) / 100;
    const l = Number(match[3]) / 100;

    // Standard HSL->RGB. Achromatic short-circuit avoids a divide-by-zero when
    // saturation is 0 (our pure whites/blacks).
    let r, g, b;
    if (s === 0) {
        r = g = b = l;
    } else {
        const hue2rgb = (p, q, t) => {
            if (t < 0) t += 1;
            if (t > 1) t -= 1;
            if (t < 1 / 6) return p + (q - p) * 6 * t;
            if (t < 1 / 2) return q;
            if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
            return p;
        };
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        r = hue2rgb(p, q, h + 1 / 3);
        g = hue2rgb(p, q, h);
        b = hue2rgb(p, q, h - 1 / 3);
    }

    const toHex = (v) =>
        Math.round(v * 255)
            .toString(16)
            .padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}
