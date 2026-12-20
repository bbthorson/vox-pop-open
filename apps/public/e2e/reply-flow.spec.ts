import { expect, test } from '@playwright/test';
import { SEED, gotoHydrated, promptPath } from './fixtures';

/**
 * The capture surface's one job: record a reply and hand it to the auth gate.
 *
 * Stops at the phone-number step on purpose. Past it, "Send code" asks the BFF
 * to text a real number through Twilio Verify; nothing before it leaves the
 * browser except the page loads. The microphone is Chromium's fake device
 * (see playwright.config.ts).
 */
test('a responder can record a reply and reach the phone-number step', async ({ page }) => {
    await gotoHydrated(page, promptPath());
    await expect(page.getByRole('heading', { level: 1, name: SEED.audioPromptTitle })).toBeVisible();

    await page.getByRole('button', { name: 'Start recording your reply' }).click();
    const stop = page.getByRole('button', { name: 'Stop recording' });
    await expect(stop).toBeVisible();
    // Long enough for the recorder to have captured a chunk; a zero-length take
    // is a different (error) path.
    await page.waitForTimeout(1_500);
    await stop.click();

    const send = page.getByRole('button', { name: `Send reply to ${SEED.displayName}` });
    await expect(send).toBeVisible();
    await expect(page.getByRole('button', { name: 'Discard recording' })).toBeVisible();
    await send.click();

    // Prompt pages now open on AT Protocol first (#5). Verify that door, then
    // switch to the phone fallback whose submit stays disabled until a full
    // number is entered.
    await expect(page.getByLabel('Reply as your atproto account')).toBeVisible();
    await page.getByRole('button', { name: 'No account? Use your phone number' }).click();

    const sendCode = page.getByRole('button', { name: 'Send code' });
    await expect(sendCode).toBeVisible();
    await expect(sendCode).toBeDisabled();
});
