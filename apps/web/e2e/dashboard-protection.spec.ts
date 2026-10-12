import { test, expect } from '@playwright/test';

/**
 * A signed-in user with no profile belongs at `/onboard`, not in the dashboard.
 *
 * The setup is one request now. It used to be four — custom token from
 * `/api/auth/e2e-login`, exchange at the Identity Toolkit emulator, POST the ID
 * token to `/api/auth/session`, then navigate — and it had been failing at step
 * three for two identity phases: `/api/auth/session` does not exist, and
 * `/api/v1/auth/session` has been DELETE-only since the BFF started signing its
 * own JWTs. e2e-login now mints the session directly (Drift #8).
 */
test.describe('Dashboard Route Protection & Redirection', () => {
  test('should redirect to /onboard from /people if profile is missing', async ({ page }) => {
    // A uid that has never been seen. e2e-login leaves it unonboarded — a
    // profile whose `handle` is empty — which is the condition
    // `(dashboard)/layout` keys the `/onboard` redirect on.
    //
    // Note it is NOT "no profile at all": that state bounces to `/login` via
    // `requireProfile`, one layer earlier. Two different missing-ness states,
    // two different destinations.
    const newUid = 'new-unonboarded-user-' + Date.now();

    const loginRes = await page.request.post('/api/auth/e2e-login', {
      data: { uid: newUid },
    });

    // No skip on a 404: playwright.config.ts starts the stack with dev-login
    // enabled, so a missing route here is a broken setup, not an optional one.
    expect(loginRes.ok(), `e2e-login failed (${loginRes.status()}): ${await loginRes.text()}`).toBeTruthy();

    await page.goto('/people');

    await expect(page).toHaveURL(/\/onboard/);
  });
});
