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

    // No skip on a 404: playwright.config.ts starts the stack with dev-login
    // enabled, so a missing route here is a broken setup, not an optional one.
    expect(loginRes.ok(), `e2e-login failed (${loginRes.status()}): ${await loginRes.text()}`).toBeTruthy();

    // `page.request` shares its cookie jar with `page`, so the session set by
    // the call above is already attached to this navigation.
    await page.goto('/');
    await expect(page).not.toHaveURL(/.*login/);
});
