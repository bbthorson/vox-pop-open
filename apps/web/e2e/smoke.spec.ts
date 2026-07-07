import { test, expect } from '@playwright/test';

/**
 * Smoke test using standardized data-testid identifiers.
 * This verifies that the UI is "agent-friendly" and observable.
 */
test.describe('Dashboard Smoke Test (via data-testid)', () => {
  
  test.beforeEach(async ({ page }) => {
    // Navigate to the app
    await page.goto('/');
    
    // Perform Dev Login to reach dashboard
    // Using the bypass logic if available or just clicking the dev login button
    await page.goto('/login');
    const devLoginButton = page.locator('button:has-text("Dev Login")');
    if (await devLoginButton.isVisible()) {
      await devLoginButton.click();
    }
    
    // Wait for redirect to dashboard
    await expect(page).toHaveURL(/\/(?:\?.*)?$/);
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
    await expect(page.getByTestId('header-logo')).toBeVisible();
    await expect(page.getByTestId('header-settings-button')).toBeVisible();
    
    // Check Main Layout
    await expect(page.getByTestId('layout-main')).toBeVisible();
  });

  test('should navigate to settings and back', async ({ page }) => {
    // Click settings button in header
    await page.getByTestId('header-settings-button').click();
    await expect(page).toHaveURL(/\/settings/);
    
    // Check settings inputs
    await expect(page.getByTestId('settings-handle-input')).toBeVisible();
    await expect(page.getByTestId('settings-bio-input')).toBeVisible();
    
    // Click logout (just to verify identifier, don't necessarily need to complete it if it breaks session)
    await expect(page.getByTestId('settings-logout-button')).toBeVisible();
  });

  test('should navigate to new prompt flow', async ({ page }) => {
    // Dashboard header usually has "New Prompt" button
    await page.getByTestId('header-new-prompt-button').click();
    
    await expect(page).toHaveURL(/\/prompts\/new/);
    await expect(page.getByTestId('create-prompt-container')).toBeVisible();
    await expect(page.getByTestId('record-audio-button')).toBeVisible();
  });
});
