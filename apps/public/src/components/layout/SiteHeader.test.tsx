import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import {
    APP_HEADER_BAR,
    APP_HEADER_BRAND_WORDMARK,
    APP_HEADER_LEFT,
    APP_HEADER_MEASURE,
    APP_HEADER_RIGHT,
    APP_HEADER_ROW,
} from '@vox-pop/ui/config/app-header';
import SiteHeader from './SiteHeader';

/** Every class in a space-separated Tailwind string is present on the element. */
function hasAllClasses(el: Element | null | undefined, classes: string) {
    const actual = new Set((el?.className ?? '').split(/\s+/));
    return classes.split(/\s+/).filter(Boolean).every((c) => actual.has(c));
}

/**
 * Guards the two things that went wrong when the marketing header and the
 * capture surface's header were separate components:
 *
 *  1. The auth CTAs pointed at `APP_CONFIG.BASE_URL`. apps/marketing pinned
 *     that at the inbox host; the consolidated apps/public sets it to the apex,
 *     which serves no `/login` or `/dashboard` — both fell through to the
 *     `[handle]` catch-all and 404'd. Same class of bug as the one
 *     PublicPromptHeaderActions.test.tsx already guards.
 *  2. The capture surface duplicated the creator's identity, once here as a
 *     centred `@handle` and again in the prompt hero. The header no longer
 *     renders identity at all.
 */
describe('SiteHeader', () => {
    const INBOX = APP_CONFIG.INBOX_BASE_URL;

    it('marketing: sends Sign in / Get started to the INBOX origin, not the apex', () => {
        render(<SiteHeader variant="marketing" currentPath="/" />);
        expect(screen.getByRole('link', { name: /sign in/i })).toHaveAttribute(
            'href',
            `${INBOX}/login`,
        );
        expect(screen.getByRole('link', { name: /get started/i })).toHaveAttribute(
            'href',
            `${INBOX}/dashboard`,
        );
    });

    it('marketing: no auth link resolves against this app\'s own origin', () => {
        // The regression guard. apps/public serves neither route, so any
        // same-origin (or apex) auth href is a production 404 — and invisible
        // unless asserted, because the link still renders and still looks fine.
        render(<SiteHeader variant="marketing" currentPath="/" />);
        for (const link of screen.getAllByRole('link')) {
            const href = link.getAttribute('href') ?? '';
            if (!/\/(login|dashboard)$/.test(href)) continue;
            // Absolute, and on the inbox host specifically — a relative
            // `/login`, or an absolute one on APP_CONFIG.BASE_URL (the apex),
            // both land on the `[handle]` catch-all.
            expect(href.startsWith(`${INBOX}/`)).toBe(true);
        }
    });

    it('marketing: keeps the nav and marks the current path', () => {
        render(<SiteHeader variant="marketing" currentPath="/pricing" />);
        const nav = screen.getByRole('navigation');
        const pricing = within(nav).getByRole('link', { name: 'Pricing' });
        const help = within(nav).getByRole('link', { name: 'Help' });
        expect(pricing).toHaveClass('text-foreground');
        expect(pricing).toHaveAttribute('aria-current', 'page');
        expect(help).toHaveClass('text-muted-foreground');
        expect(help).not.toHaveAttribute('aria-current');
    });

    it('marketing: highlights parent nav link on nested routes like /help/*', () => {
        render(<SiteHeader variant="marketing" currentPath="/help/getting-started" />);
        const nav = screen.getByRole('navigation');
        const help = within(nav).getByRole('link', { name: 'Help' });
        expect(help).toHaveClass('text-foreground');
        expect(help).toHaveAttribute('aria-current', 'page');
        expect(within(nav).getByRole('link', { name: 'For podcasters' })).not.toHaveAttribute(
            'aria-current',
        );
    });

    it('public: renders no nav and no creator identity', () => {
        // The prompt hero owns attribution (avatar + "asked by …"). A handle
        // here would be the second copy of it on one viewport.
        const { container } = render(<SiteHeader variant="public" />);
        expect(screen.queryByRole('navigation')).toBeNull();
        expect(container.textContent).not.toMatch(/@/);
        // …but the auth affordance stays, on the inbox origin.
        expect(screen.getByRole('link', { name: /sign in/i })).toHaveAttribute(
            'href',
            `${INBOX}/login`,
        );
    });

    it('public: stays shrink-0 so the h-dvh prompt shell cannot squeeze it', () => {
        const { container } = render(<SiteHeader variant="public" />);
        expect(container.querySelector('header')).toHaveClass('shrink-0');
    });

    /**
     * Structural parity with apps/web's AppHeader. Neither component can import
     * the other (this one renders under Astro; that one is a Next client
     * component), so the shared thing is the geometry in
     * `@vox-pop/ui/config/app-header` — and only a test keeps either from being
     * restyled inline and drifting back apart.
     *
     * AppHeader.test.tsx asserts the mirror of this against the same constants.
     */
    describe('shares @vox-pop/ui/config/app-header geometry with apps/web', () => {
        it.each(['marketing', 'public'] as const)(
            '%s: bar → row → left/right clusters, all from the shared contract',
            (variant) => {
                const { container } = render(<SiteHeader variant={variant} />);
                const bar = container.querySelector('header');
                expect(hasAllClasses(bar, APP_HEADER_BAR)).toBe(true);

                const row = bar?.firstElementChild;
                expect(hasAllClasses(row, APP_HEADER_ROW)).toBe(true);
                expect(
                    hasAllClasses(
                        row,
                        variant === 'marketing'
                            ? APP_HEADER_MEASURE.wide
                            : APP_HEADER_MEASURE.editorial,
                    ),
                ).toBe(true);

                // Exactly two clusters. The marketing mobile menu button used
                // to be an unwrapped third child of the row, so on mobile the
                // right-hand slot wasn't the right cluster at all.
                expect(row?.children).toHaveLength(2);
                expect(hasAllClasses(row?.firstElementChild, APP_HEADER_LEFT)).toBe(true);
                expect(hasAllClasses(row?.lastElementChild, APP_HEADER_RIGHT)).toBe(true);
            },
        );

        it.each(['marketing', 'public'] as const)(
            '%s: brand lockup is the mark plus the wordmark, same as apps/web',
            (variant) => {
                // The mark was missing here entirely: a visitor crossing from
                // this surface to the inbox met two different brands.
                const { container } = render(<SiteHeader variant={variant} />);
                const brand = container.querySelector('header a[href="/"]');
                expect(brand?.querySelector('img')).toHaveAttribute('src', '/favicon.svg');
                expect(hasAllClasses(brand?.querySelector('span'), APP_HEADER_BRAND_WORDMARK)).toBe(
                    true,
                );
            },
        );
    });
});
