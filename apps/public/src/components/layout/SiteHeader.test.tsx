import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import SiteHeader from './SiteHeader';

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
        expect(within(nav).getByRole('link', { name: 'Pricing' })).toHaveClass(
            'text-foreground',
        );
        expect(within(nav).getByRole('link', { name: 'Help' })).toHaveClass(
            'text-muted-foreground',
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
});
