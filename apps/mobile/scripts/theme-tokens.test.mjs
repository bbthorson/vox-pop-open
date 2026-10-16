import { describe, it, expect } from 'vitest';
import { cssVar, hslFragmentToHex, isColorToken } from './theme-tokens.mjs';

/**
 * The generator's colour math.
 *
 * `theme:check` already catches a *stale* `theme.generated.ts` by re-running the
 * generator and diffing. What it cannot catch is the generator being wrong: it
 * would happily regenerate the same incorrect hex forever and the diff would be
 * empty. These tests are the other half — they check the conversion against
 * values derived independently of the implementation.
 */
describe('cssVar', () => {
    it('kebab-cases camelCase token keys', () => {
        expect(cssVar('mutedForeground')).toBe('muted-foreground');
        expect(cssVar('surfaceRaised')).toBe('surface-raised');
        expect(cssVar('primaryForeground')).toBe('primary-foreground');
    });

    it('leaves single-word keys alone', () => {
        expect(cssVar('primary')).toBe('primary');
        expect(cssVar('border')).toBe('border');
        expect(cssVar('radius')).toBe('radius');
    });

    it('handles consecutive capitals one at a time', () => {
        // Not a case in the palette today, but the regex is per-character and
        // this pins what it actually does rather than what one might assume.
        expect(cssVar('someABCValue')).toBe('some-a-b-c-value');
    });
});

describe('hslFragmentToHex', () => {
    it('converts the achromatic extremes', () => {
        // s === 0 takes the short-circuit branch that avoids a divide-by-zero.
        expect(hslFragmentToHex('0 0% 100%')).toBe('#ffffff');
        expect(hslFragmentToHex('0 0% 0%')).toBe('#000000');
        expect(hslFragmentToHex('210 0% 50%')).toBe('#808080');
    });

    it('converts the primary sRGB hues at full saturation', () => {
        expect(hslFragmentToHex('0 100% 50%')).toBe('#ff0000');
        expect(hslFragmentToHex('120 100% 50%')).toBe('#00ff00');
        expect(hslFragmentToHex('240 100% 50%')).toBe('#0000ff');
        expect(hslFragmentToHex('60 100% 50%')).toBe('#ffff00');
        expect(hslFragmentToHex('180 100% 50%')).toBe('#00ffff');
        expect(hslFragmentToHex('300 100% 50%')).toBe('#ff00ff');
    });

    it('takes the l >= 0.5 branch as well as the l < 0.5 one', () => {
        // `q = l < 0.5 ? l * (1 + s) : l + s - l * s` — both sides need cover.
        expect(hslFragmentToHex('0 100% 25%')).toBe('#800000');
        expect(hslFragmentToHex('0 100% 75%')).toBe('#ff8080');
    });

    it('converts the real brand tokens', () => {
        // The coral primary and the warm border, straight from
        // packages/design-tokens. If a refactor changes rounding, these move.
        expect(hslFragmentToHex('12 92% 58%')).toBe('#f65931'); // primary, light
        expect(hslFragmentToHex('14 90% 62%')).toBe('#f57047'); // primary, dark
        expect(hslFragmentToHex('30 20% 90%')).toBe('#ebe6e0'); // border, light
        expect(hslFragmentToHex('224 71% 4%')).toBe('#030711'); // background, dark
    });

    it('accepts fractional hue and percentage components', () => {
        // The shadcn-derived tokens carry decimals — `215.4 16.3% 46.9%`.
        expect(hslFragmentToHex('215.4 16.3% 46.9%')).toBe('#64748b');
        expect(hslFragmentToHex('0 84.2% 60.2%')).toBe('#ef4444');
    });

    it('tolerates surrounding whitespace and internal runs of spaces', () => {
        expect(hslFragmentToHex('  12 92% 58%  ')).toBe('#f65931');
        expect(hslFragmentToHex('12   92%   58%')).toBe('#f65931');
    });

    it('always returns a six-digit lowercase hex', () => {
        // Each channel is padStart(2) — without it, a dark blue would emit
        // `#3711` and every downstream colour prop would silently break.
        for (const fragment of ['224 71% 4%', '0 0% 1%', '120 100% 2%']) {
            expect(hslFragmentToHex(fragment)).toMatch(/^#[0-9a-f]{6}$/);
        }
    });

    it('throws on a malformed fragment rather than emitting a wrong colour', () => {
        // A bad token should fail the build loudly. Silently yielding #000000
        // would ship an invisible-text palette.
        for (const bad of ['', 'red', '#ff0000', 'hsl(12 92% 58%)', '12 92 58', '12 92% 58']) {
            expect(() => hslFragmentToHex(bad)).toThrow(/Unparseable HSL fragment/);
        }
    });
});

describe('isColorToken', () => {
    it('accepts the bare HSL fragments design tokens store colours as', () => {
        expect(isColorToken('12 92% 58%')).toBe(true);
        expect(isColorToken('0 0% 100%')).toBe(true);
        // Fractional hue/sat/lightness are used in the palette.
        expect(isColorToken('27.5 14.2% 96.5%')).toBe(true);
        expect(isColorToken('  12 92% 58%  ')).toBe(true);
    });

    it('rejects the lengths, so a new one cannot break the generator again', () => {
        // `radiusPlate` arrived with the editorial register and threw on every
        // run until this stopped being a hand-maintained name list.
        expect(isColorToken('0.75rem')).toBe(false);
        expect(isColorToken('0rem')).toBe(false);
    });

    it('rejects a composed shadow, which carries its own hsl() calls', () => {
        expect(isColorToken('0 1px 2px hsl(24 20% 12% / 0.06)')).toBe(false);
    });

    it('rejects non-strings and near-misses rather than guessing', () => {
        expect(isColorToken(undefined)).toBe(false);
        expect(isColorToken(null)).toBe(false);
        expect(isColorToken(12)).toBe(false);
        // Missing the percent signs — an hsl() wrapper is not our storage form.
        expect(isColorToken('12 92 58')).toBe(false);
        expect(isColorToken('hsl(12 92% 58%)')).toBe(false);
    });
});
