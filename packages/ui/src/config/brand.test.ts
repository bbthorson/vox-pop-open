// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { lightTokens, darkTokens } from '@vox-pop/design-tokens/tokens';
import { BRAND_COLORS } from './brand';

/**
 * Guards the hex twin of the tokens.
 *
 * `BRAND_COLORS` exists because OG images, the web manifest, and browser
 * `theme-color` have no cascade to read `hsl(var(--primary))` from. That makes
 * it a hand-maintained copy of values that live somewhere else — precisely the
 * arrangement that rotted before: `primary` sat one rounding step off its
 * token, and `bgDark` kept a navy hex for a background that had become
 * espresso. Both were only noticed when a lint rule forced someone to look.
 *
 * So the conversion is asserted rather than trusted. `hslToHex` below mirrors
 * the browser's `hsl()` rendering, the same way the mobile theme generator's
 * `hslFragmentToHex` does — the two are independent implementations of the
 * same standard conversion, which is a feature here.
 */
function hslToHex(fragment: string): string {
    const match = fragment.trim().match(/^([\d.]+)\s+([\d.]+)%\s+([\d.]+)%$/);
    if (!match) throw new Error(`Unparseable HSL fragment: "${fragment}"`);

    const h = Number(match[1]) / 360;
    const s = Number(match[2]) / 100;
    const l = Number(match[3]) / 100;

    let r: number, g: number, b: number;
    if (s === 0) {
        r = g = b = l;
    } else {
        const hue2rgb = (p: number, q: number, t: number) => {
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

    const toHex = (v: number) =>
        Math.round(v * 255)
            .toString(16)
            .padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

describe('BRAND_COLORS', () => {
    it.each([
        ['primary', BRAND_COLORS.primary, lightTokens.primary],
        ['primaryOnDark', BRAND_COLORS.primaryOnDark, darkTokens.primary],
        ['bgDark', BRAND_COLORS.bgDark, darkTokens.background],
    ])('%s is the hex of its token', (_name, hex, fragment) => {
        expect(hex.toLowerCase()).toBe(hslToHex(fragment));
    });

    it('keeps the two coral expressions distinct', () => {
        // If these ever collapse to one value, one of the two OG usages —
        // coral-as-fill or coral-as-text — has silently lost its contrast.
        expect(BRAND_COLORS.primary).not.toBe(BRAND_COLORS.primaryOnDark);
    });

    /**
     * The remaining greys have no token: they exist only inside OG cards. This
     * test does not assert a value for them, it just pins the fact that they
     * are deliberately untokenized, so anyone adding a token later knows to
     * come back here rather than assuming the omission was an oversight.
     */
    it('documents the OG-only greys as untokenized', () => {
        for (const key of ['textMuted', 'textSubtle', 'border', 'borderLight'] as const) {
            expect(BRAND_COLORS[key]).toMatch(/^#[0-9a-fA-F]{6}$/);
        }
    });
});
