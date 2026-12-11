import { expect, test } from '@playwright/test';
import { SEED, profilePath } from './fixtures';

test.describe('profile page on a phone', () => {
    test('shows the creator and their prompts', async ({ page }) => {
        await page.goto(profilePath());
        await expect(page.getByRole('heading', { level: 1, name: SEED.displayName })).toBeVisible();
        await expect(page.getByRole('link', { name: SEED.audioPromptTitle })).toBeVisible();
    });

    test('the footer offers a way into the product', async ({ page }) => {
        await page.goto(profilePath());
        const legal = page.getByRole('navigation', { name: 'Legal' });
        await expect(legal.getByRole('link', { name: 'Privacy' })).toBeVisible();
        await expect(legal.getByRole('link', { name: 'Terms' })).toBeVisible();
        await expect(legal.getByRole('link', { name: 'Open your own line' })).toBeVisible();
    });
});
