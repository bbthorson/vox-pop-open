import { test, expect, type Locator, type Page } from '@playwright/test';

/**
 * Click a link and wait until the URL matches, re-clicking if the click was lost.
 *
 * `next dev` compiles a route on its first request and can answer the first
 * client navigation to it with a full document reload; a click that lands while
 * the old document is being torn down simply vanishes. Retrying the click until
 * the URL moves is the standard Playwright answer to that, and it cannot mask a
 * real broken link: a link that never navigates still fails, at the timeout.
 */
async function clickUntilUrl(page: Page, link: Locator, url: RegExp) {
  await expect(async () => {
    await link.click();
    // Long enough for a navigation that is genuinely in flight to land:
    // re-clicking sooner restarts it, and a slow route never arrives.
    await expect(page).toHaveURL(url, { timeout: 15_000 });
  }).toPass({ timeout: 50_000 });
  await page.waitForLoadState('load');
}

/**
 * Smoke test using standardized data-testid identifiers.
 * This verifies that the UI is "agent-friendly" and observable.
 */
test.describe('Dashboard Smoke Test (via data-testid)', () => {
  test.beforeEach(async ({ page }) => {
    // Sign in through the API, as the other specs do. This used to click a
    // "Dev Login" button only `if (await button.isVisible())` — a check that
    // races page load, so the test sometimes never signed in at all.
    const login = await page.request.post('/api/auth/dev-login');
    expect(login.ok(), `dev-login failed (${login.status()})`).toBeTruthy();

    await page.goto('/');
    // Wait for the dashboard to settle on its canonical URL. AppLayout's mount
    // effect rewrites a bare `/` to `/?tab=inbox` with `replaceState`; a click
    // that lands before that runs can have its navigation clobbered by it.
    await expect(page).toHaveURL(/\/\?tab=inbox/);
  });

  test('should navigate global layout components', async ({ page }) => {
    // Check Sidebar
    const sidebar = page.getByTestId('sidebar-container');
    await expect(sidebar).toBeVisible();
    await expect(page.getByTestId('sidebar-logo')).toBeVisible();
    
    // Check Navigation Links
    await expect(page.getByTestId('sidebar-nav-link-prompts')).toBeVisible();
    await expect(page.getByTestId('sidebar-nav-link-relationships')).toBeVisible();
    
    // Check Header
    await expect(page.getByTestId('header-container')).toBeVisible();
    // The header logo is mobile-only (`md:hidden`); at this desktop viewport the
    // sidebar carries the brand, checked above.
    await expect(page.getByTestId('header-logo')).toBeHidden();
    await expect(page.getByTestId('header-settings-button')).toBeVisible();
    
    // Check Main Layout
    await expect(page.getByTestId('layout-main')).toBeVisible();
  });

  test('should navigate settings hub → profile section and back', async ({ page }) => {
    // The header's account menu (S6) holds Settings and Log out. Retry the
    // open in case the first click lands before hydration, which follows the
    // trigger's own /settings href instead — either way we end up there.
    await expect(async () => {
      if (page.url().endsWith('/settings')) return;
      await page.getByTestId('header-settings-button').click();
      if (page.url().endsWith('/settings')) return;
      await page.getByTestId('user-menu-settings').click({ timeout: 2_000 });
      await expect(page).toHaveURL(/\/settings$/, { timeout: 15_000 });
    }).toPass({ timeout: 50_000 });
    await page.waitForLoadState('load');

    // The hub is a list of section rows, not a single stacked form. Sign-out
    // lives here so it's one tap from anywhere.
    await expect(page.getByTestId('settings-section-profile')).toBeVisible();
    // Every section is a row, Call routing included — it used to hang off a
    // channel strip that could fail to render and take the only way in with it.
    await expect(page.getByTestId('settings-section-calls')).toBeVisible();
    await expect(page.getByTestId('settings-section-notifications')).toBeVisible();
    await expect(page.getByTestId('settings-section-account')).toBeVisible();
    // The seeded free user belongs to no org, so the memberships row is absent.
    await expect(page.getByTestId('settings-section-organizations')).toHaveCount(0);
    await expect(page.getByTestId('settings-logout-button')).toBeVisible();

    // Drill into the public-profile section — the fields moved here.
    await clickUntilUrl(page, page.getByTestId('settings-section-profile'), /\/settings\/profile/);
    // The seeded creator signs in with an atproto account, which is their
    // handle, so it is shown rather than edited.
    await expect(page.getByTestId('settings-handle-atproto')).toHaveText('@devtester.test');
    await expect(page.getByTestId('settings-bio-input')).toBeVisible();
    await expect(page.getByTestId('settings-save-button')).toBeVisible();

    // …and back up to the hub.
    await clickUntilUrl(page, page.getByTestId('settings-back-link'), /\/settings$/);
  });

  test('should navigate to new prompt flow', async ({ page }) => {
    await clickUntilUrl(page, page.getByTestId('header-new-prompt-button'), /\/prompts\/new/);
    await expect(page.getByTestId('create-prompt-container')).toBeVisible();
    await expect(page.getByTestId('record-audio-button')).toBeVisible();
  });
});
