import { test, expect } from '@playwright/test';

// apps/web is the app (app.voxpop), not the marketing front door — the
// (marketing) route group was removed in the apex→marketing cutover. The
// root now redirects to /dashboard, which the middleware gates to /login for
// signed-out visitors. The marketing homepage lives on the apex (apps/marketing).
test('root redirects signed-out visitors to login', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
});

test('login page renders', async ({ page }) => {
  await page.goto('/login');
  await expect(page).toHaveTitle(/Vox Pop/);
});
