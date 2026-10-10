import { test, expect } from '@playwright/test';

/**
 * Programmatic sign-in for an operator-named account, without touching the UI.
 *
 * No third-party credential is involved: the BFF signs the session JWT itself.
 * See `docs/testing/e2e-master-account.md`.
 */
test('Master Account Programmatic Login', async ({ page }) => {
    const masterUid = process.env.E2E_MASTER_ACCOUNT_UID || 'vox-pop-master';

    const loginRes = await page.request.post('/api/auth/e2e-login', {
        data: { uid: masterUid },
    });

    if (loginRes.status() === 404) {
        test.skip(true, '/api/auth/e2e-login not available (needs NODE_ENV=development|test and NEXT_PUBLIC_DEV_LOGIN=true)');
        return;
    }

    expect(loginRes.ok(), `Login failed: ${await loginRes.text()}`).toBeTruthy();

    // `page.request` shares its cookie jar with `page`, so the session set by
    // the call above is already attached to this navigation.
    await page.goto('/');
    await expect(page).not.toHaveURL(/.*login/);
});
