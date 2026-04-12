/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-unused-vars */
import { test, expect } from '@playwright/test';

test.describe('Auth Popup Flow', () => {
  test('should complete login in popup and send message to opener', async ({ page, context }) => {
    // 1. Load a page that will act as the 'opener'
    await page.goto('/');

    // 2. Set up a listener for the postMessage in the opener page
    await page.evaluate(() => {
      (window as any).authMessageReceived = null;
      window.addEventListener('message', (event) => {
        if (event.data.type === 'vox-pop-auth-success') {
          (window as any).authMessageReceived = event.data;
        }
      });
    });

    // 3. Open the login page in popup mode
    const popupPromise = page.waitForEvent('popup');
    await page.evaluate(() => {
      window.open('/login?mode=popup', 'vox-pop-auth', 'width=500,height=600');
    });
    const popup = await popupPromise;

    // 4. Perform login in the popup
    // Note: Using Dev Login button for automation
    const devLoginButton = popup.locator('button:has-text("Dev Login")');
    if (await devLoginButton.isVisible()) {
      await devLoginButton.click();
    } else {
      // Fallback for non-dev env if needed, but dev login is preferred for E2E
      test.skip();
    }

    // 5. Wait for popup to close
    await popup.waitForEvent('close');

    // 6. Verify opener received the message
    const authData = await page.evaluate(() => (window as any).authMessageReceived);
    expect(authData).not.toBeNull();
    expect(authData.type).toBe('vox-pop-auth-success');
    expect(authData.user).toHaveProperty('uid');
  });
});
