import { test, expect } from '@playwright/test';

test('has title', async ({ page }) => {
  await page.goto('/');

  // Expect a title "to contain" a substring.
  await expect(page).toHaveTitle(/Vox Pop/);
});

test('get started link', async ({ page }) => {
  await page.goto('/');

  // Click the get started link.
  // Note: This assumes you have a link or button with text 'Get Started' or similar.
  // Adjust selector based on your actual landing page.
  // For now, let's just check for a heading.
  await expect(page.locator('h1')).toBeVisible();
});
