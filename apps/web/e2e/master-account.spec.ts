import { test, expect } from '@playwright/test';

test('Master Account Programmatic Login', async ({ page }) => {
    const masterUid = process.env.FIREBASE_MASTER_ACCOUNT_UID || 'vox-pop-master';
    const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;

    if (!apiKey) {
        console.warn('Skipping test: NEXT_PUBLIC_FIREBASE_API_KEY not set');
        test.skip();
    }

    // 1. Get Custom Token
    const customTokenRes = await page.request.post('/api/auth/e2e-login', {
        data: { uid: masterUid }
    });

    if (customTokenRes.status() === 404) {
        console.warn('Skipping test: /api/auth/e2e-login not available (requires NODE_ENV=test)');
        test.skip();
    }

    expect(customTokenRes.ok()).toBeTruthy();
    const { token: customToken } = await customTokenRes.json();

    // 2. Exchange for ID Token
    const exchangeRes = await page.request.post(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${apiKey}`, {
        data: {
            token: customToken,
            returnSecureToken: true
        }
    });
    
    expect(exchangeRes.ok()).toBeTruthy();
    const { idToken } = await exchangeRes.json();

    // 3. Set Session Cookie (using page.request shares cookies with page)
    const sessionRes = await page.request.post('/api/auth/session', {
        headers: {
            'Authorization': `Bearer ${idToken}`
        }
    });
    expect(sessionRes.ok()).toBeTruthy();

    // 4. Verify Login by visiting a protected page
    await page.goto('/dashboard');
    // Should NOT be redirected to /login
    await expect(page).toHaveURL(/.*dashboard/);
});
