import { test, expect } from '@playwright/test';

test.describe('Dashboard Route Protection & Redirection', () => {
  test('should redirect to /onboard from /dashboard/people if profile is missing', async ({ page }) => {
    // 1. Login with a NEW user who doesn't have a profile yet
    // dev-login creates a user 'devtester' with handle 'devtester'.
    // I'll use a different UID that I know doesn't have a profile.
    
    const newUid = 'new-unonboarded-user-' + Date.now();
    const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;

    if (!apiKey) {
      test.skip(true, 'NEXT_PUBLIC_FIREBASE_API_KEY not set');
      return;
    }

    // Get Custom Token
    const customTokenRes = await page.request.post('/api/auth/e2e-login', {
      data: { uid: newUid }
    });
    const { token: customToken } = await customTokenRes.json();

                // Exchange for ID Token (using local emulator)

                const exchangeRes = await page.request.post(`http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${apiKey}`, {

                  data: {

                    token: customToken,

                    returnSecureToken: true

                  }

                });

        expect(exchangeRes.ok(), `Exchange failed: ${await exchangeRes.text()}`).toBeTruthy();

        const { idToken } = await exchangeRes.json();

    

        // Set Session Cookie

        const sessionRes = await page.request.post('/api/auth/session', {

          headers: {

            'Authorization': `Bearer ${idToken}`

          }

        });

        expect(sessionRes.ok(), `Session creation failed: ${await sessionRes.text()}`).toBeTruthy();

    

        // 2. Attempt to go directly to /dashboard/people
    await page.goto('/dashboard/people');
    
    // 3. Should be redirected to /onboard
    await expect(page).toHaveURL(/\/onboard/);
  });
});
