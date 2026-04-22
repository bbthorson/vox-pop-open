import { test, expect } from '@playwright/test';

/**
 * Embed-mode smoke for the editorial prompt page.
 *
 * Requires the local Firebase emulator with the seed fixture applied — same
 * setup as the non-embed spec (prompt-editorial-flow.spec.ts).
 *
 * Verifies:
 *   - `?mode=embed` renders the editorial hero + dots.
 *   - AppHeader / public footer / share button are stripped — an embed
 *     hosts no on-page auth, so the share affordance and page chrome
 *     would be dead weight.
 *   - The editorial theme class applies inside the embed wrapper (the
 *     AppLayout embed branch does not put it on Shell).
 *   - JSON-LD stays wired in embed mode too.
 *
 * Does not exercise record → accept → top-frame redirect — that needs
 * mic stubbing + a separate top-frame assertion, and is better covered
 * in its own spec.
 */
test.describe('Embed mode prompt page', () => {
    test('renders the editorial hero without page chrome', async ({ page }) => {
        await page.goto('/@devtester/seed-prompt-audio?mode=embed');

        // Hero — serif H1 still carries the prompt title.
        await expect(
            page.getByRole('heading', {
                level: 1,
                name: "What's the worst first-date story you can bear to share?",
            })
        ).toBeVisible();

        // Handle meta tag, but in embed it's just the handle (no "A prompt from" prefix).
        await expect(page.getByText('@devtester', { exact: true })).toBeVisible();

        // Embed deliberately omits the LISTEN / REPLY inline labels —
        // DotMark positions them at ~18% from the edge which collides with
        // the centered mic / play button at narrow iframe widths. The
        // filled-coral vs ring-accent-warm distinction carries the meaning.
        await expect(page.getByText('LISTEN', { exact: true })).toHaveCount(0);
        await expect(page.getByText('REPLY', { exact: true })).toHaveCount(0);

        // Chrome should be stripped: no AppHeader logo, no share button,
        // no public footer. These selectors exist on the non-embed page.
        await expect(page.getByTestId('header-container')).toHaveCount(0);
        await expect(
            page.getByRole('button', { name: 'Share this prompt' })
        ).toHaveCount(0);
    });

    test('applies theme-editorial directly on the embed wrapper', async ({ page }) => {
        await page.goto('/@devtester/seed-prompt-audio?mode=embed');

        // AppLayout's embed branch does not apply `.theme-editorial` to
        // Shell, so the embed wrapper must carry it itself — otherwise
        // editorial tokens fall back to workspace values.
        const themedCount = await page.locator('.theme-editorial').count();
        expect(themedCount).toBeGreaterThan(0);

        // Spot-check: the warm-paper background paints the wrapper. Editorial
        // `--background` is `34 36% 97%` which resolves to rgb(250, 248, 245)
        // (give or take rounding). Workspace background would be white.
        const wrapperBg = await page
            .locator('.theme-editorial')
            .first()
            .evaluate((el) => getComputedStyle(el).backgroundColor);
        expect(wrapperBg).toMatch(/rgb\(25[0-2], 24[7-9], 24[3-6]\)/);
    });

    test('embeds escaped JSON-LD structured data in embed mode too', async ({
        page,
    }) => {
        await page.goto('/@devtester/seed-prompt-audio?mode=embed');

        const raw = await page
            .locator('script[type="application/ld+json"]')
            .first()
            .textContent();

        expect(raw).toBeTruthy();
        expect(raw).not.toMatch(/<\/script/);

        const parsed = JSON.parse(raw!);
        expect(parsed['@type']).toBe('Question');
        expect(parsed.author.url).toContain('/@devtester');
    });

    test('falls back cleanly when the prompt has no audio', async ({ page }) => {
        await page.goto('/@devtester/seed-prompt-text-only?mode=embed');

        await expect(page.getByText('Text-only prompt')).toBeVisible();
        // Reply side stays interactive — its DotMark still renders (just
        // without the REPLY label in embed).
        await expect(page.getByText('@devtester', { exact: true })).toBeVisible();
    });
});
