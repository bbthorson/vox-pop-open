import { test, expect } from '@playwright/test';

test.describe('Dashboard Performance', () => {
    test('should perform client-side navigation without full reload', async ({ page }) => {
        // 1. Go to Dashboard (Auth required, so we might get redirected or need setup)
        // Ideally we use the master account setup or dev login if available.
        // For this test, let's assume we can use the dev-login helper if in test mode.
        
        // Setup: Login as dev user
        await page.request.post('/api/auth/dev-login');

        await page.goto('/dashboard');
        await expect(page).toHaveURL(/\/dashboard/);

        // 2. Set a window property to track persistence
        await page.evaluate(() => {
            (window as any).__persisted_state = 'test-value';
        });

        // 3. Navigate to 'People' tab (assuming it exists in nav)
        const peopleLink = page.getByTestId('sidebar-nav-link-relationships');
        await peopleLink.click();

        await expect(page).toHaveURL(/\/dashboard\/people/);

        // 4. Verify window property still exists
        const state = await page.evaluate(() => (window as any).__persisted_state);
        expect(state).toBe('test-value');
    });

    test('sidebar should remain visible during navigation', async ({ page }) => {
        await page.request.post('/api/auth/dev-login');
        await page.goto('/dashboard');

        const sidebar = page.getByTestId('sidebar-container');
        await expect(sidebar).toBeVisible();

        // Navigate to People
        await page.getByTestId('sidebar-nav-link-relationships').click();
        
        // Should still be visible
        await expect(sidebar).toBeVisible();
    });
});
