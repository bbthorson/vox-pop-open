import { expect, test } from '@playwright/test';
import { SEED, promptPath } from './fixtures';

/**
 * The prompt page is pinned to exactly one viewport (`PublicShell`), so on a
 * phone it is a budget: two dots, the byline, the title and the footer share
 * the screen. These specs fail when something takes more than its share.
 */
test.describe('prompt page on a phone', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(promptPath());
        await expect(page.getByRole('heading', { level: 1, name: SEED.audioPromptTitle })).toBeVisible();
    });

    test('shows the prompt, its creator, and both dots', async ({ page }) => {
        await expect(page.getByText('asked by')).toBeVisible();
        await expect(page.getByRole('link', { name: new RegExp(SEED.displayName) })).toBeVisible();
        await expect(page.getByText('LISTEN', { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Start recording your reply' })).toBeVisible();
        await expect(page.getByText('Your response is private.')).toBeVisible();
    });

    test('the Reply dot is on screen without scrolling', async ({ page }) => {
        const reply = page.getByRole('button', { name: 'Start recording your reply' });
        const box = await reply.boundingBox();
        const viewport = page.viewportSize();
        expect(box, 'Reply button has no layout box').not.toBeNull();
        expect(viewport).not.toBeNull();
        // The whole button, not just its top edge: a half-visible record button
        // is the failure this guards against.
        expect(box!.y).toBeGreaterThanOrEqual(0);
        expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height);
    });

    test('the legal footer is a single line', async ({ page }) => {
        const legal = page.getByRole('navigation', { name: 'Legal' });
        const privacy = legal.getByRole('link', { name: 'Privacy' });
        const copyright = page.locator('footer').getByText(/©/);
        await expect(privacy).toBeVisible();
        await expect(copyright).toBeVisible();

        const privacyBox = (await privacy.boundingBox())!;
        const copyrightBox = (await copyright.boundingBox())!;
        // Same row: their vertical centres line up. A stacked copyright sits a
        // full line (~16px+) lower, so a few pixels of tolerance is plenty.
        const centre = (b: { y: number; height: number }) => b.y + b.height / 2;
        expect(Math.abs(centre(privacyBox) - centre(copyrightBox))).toBeLessThan(4);
    });
});
