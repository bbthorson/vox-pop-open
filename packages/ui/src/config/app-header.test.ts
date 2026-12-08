// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
    APP_HEADER_BAR,
    APP_HEADER_BRAND,
    APP_HEADER_BRAND_MARK,
    APP_HEADER_BRAND_WORDMARK,
    APP_HEADER_HEIGHT,
    APP_HEADER_HEIGHT_COMPACT,
    APP_HEADER_LEFT,
    APP_HEADER_MEASURE,
    APP_HEADER_RIGHT,
    APP_HEADER_ROW,
} from './app-header';

/**
 * These aren't style assertions for their own sake — each one is a property
 * some surface depends on, and the point of the module is that both headers
 * inherit it rather than each remembering it.
 */
describe('app header layout contract', () => {
    it('the bar never shrinks', () => {
        // Both apps put this header at the top of an `h-dvh` flex column
        // (apps/public's prompt pages, apps/web's login). A shrinkable bar
        // gives up its own height to the content below it.
        expect(APP_HEADER_BAR).toContain('shrink-0');
    });

    it('the bar uses the design system\'s subtle rule, not the full-strength border', () => {
        // apps/web was on `border-border`; specs/design-system.md § Visual
        // Principles calls for `border-border/50`.
        expect(APP_HEADER_BAR).toContain('border-border/50');
        expect(APP_HEADER_BAR).not.toMatch(/border-border(?!\/)/);
    });

    it('the bar is a positioning context for overlaid chrome', () => {
        // The marketing mobile menu and apps/web's centred slot are absolutely
        // positioned against it.
        expect(APP_HEADER_BAR).toContain('relative');
    });

    it('the row takes its height from the bar rather than declaring its own', () => {
        expect(APP_HEADER_ROW).toContain('h-full');
        expect(APP_HEADER_ROW).not.toMatch(/\bh-\d/);
    });

    it('every measure ships its own gutters', () => {
        // A measure without padding would let the lockup touch the viewport
        // edge on the uncapped (dashboard) bar.
        for (const measure of Object.values(APP_HEADER_MEASURE)) {
            expect(measure).toMatch(/(^|\s)px-\d/);
        }
    });

    it('the left cluster yields and the right cluster does not', () => {
        // A long page title truncates instead of pushing the actions off-bar.
        expect(APP_HEADER_LEFT).toContain('min-w-0');
        expect(APP_HEADER_RIGHT).toContain('shrink-0');
    });

    it('the brand lockup is a mark plus an Arvo wordmark', () => {
        // apps/public rendered the wordmark alone, and apps/web rendered it in
        // Rubik — two different brands on two surfaces of one product.
        expect(APP_HEADER_BRAND).toContain('items-center');
        expect(APP_HEADER_BRAND_MARK).toContain('h-8');
        expect(APP_HEADER_BRAND_WORDMARK).toContain('font-heading');
    });

    it('the compact height is the mobile height, not a third value', () => {
        // The capture surface holds 56px at every width; it must be the same
        // 56px the default starts at, or the two bars disagree on mobile too.
        expect(APP_HEADER_HEIGHT.split(' ')[0]).toBe(APP_HEADER_HEIGHT_COMPACT);
    });

    it('exposes no class built by interpolation', () => {
        // Tailwind regex-greps these files (src for apps/web, dist for
        // apps/public). A composed class name is silently purged.
        const all = [
            APP_HEADER_BAR,
            APP_HEADER_HEIGHT,
            APP_HEADER_HEIGHT_COMPACT,
            APP_HEADER_ROW,
            ...Object.values(APP_HEADER_MEASURE),
            APP_HEADER_LEFT,
            APP_HEADER_RIGHT,
            APP_HEADER_BRAND,
            APP_HEADER_BRAND_MARK,
            APP_HEADER_BRAND_WORDMARK,
        ];
        for (const value of all) {
            expect(value).not.toContain('$');
            expect(value.trim()).toBe(value);
        }
    });
});
