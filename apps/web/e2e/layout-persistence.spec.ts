import { test, expect } from '@playwright/test';

test.describe('Dashboard Layout Persistence', () => {
  test('should persist the layout (no full reload or unmount) when navigating', async ({ page }) => {
    // 1. Login using dev-login (handles user creation and cookie setting)
    const loginRes = await page.request.post('/api/auth/dev-login');
    expect(loginRes.ok(), 'Dev login failed').toBeTruthy();

    // 2. Go to Dashboard
    await page.goto('/dashboard');
    
    // 3. Mark the window object to detect full page reloads
    await page.evaluate(() => {
      (window as any).__layoutPersistent = true;
    });

    // 4. Mark the sidebar DOM element to detect unmounting
    // We add a custom property to the DOM node itself.
    // If the component unmounts/remounts, the DOM node will be new and this property will be lost.
    await page.locator('[data-testid="sidebar-container"]').evaluate((el) => {
        (el as any).__persistentNode = true;
    });

    // 5. Navigate to People
    const peopleLink = page.locator('[data-testid="sidebar-nav-link-relationships"]');
    await expect(peopleLink).toBeVisible();
    await peopleLink.click({ force: true });
    
    // Wait for URL
    await expect(page).toHaveURL(/\/dashboard\/people/, { timeout: 10000 });

    // 6. Verify Checks
    // Check 1: Full Page Reload (Window property persistence)
    const isWindowPersistent = await page.evaluate(() => (window as any).__layoutPersistent);
    expect(isWindowPersistent, 'Window property lost: Full Page Reload occurred').toBe(true);

    // Check 2: Component Unmount (DOM node persistence)
    const isNodePersistent = await page.locator('[data-testid="sidebar-container"]').evaluate((el) => (el as any).__persistentNode);
    expect(isNodePersistent, 'Sidebar DOM node property lost: Component unmounted/remounted').toBe(true);
  });
});