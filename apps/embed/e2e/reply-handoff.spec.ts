import { expect, test } from '@playwright/test';
import { PUBLIC_ORIGIN, SEED, embedOnHostPage } from './fixtures';

/**
 * The embed never signs anyone in. A reply is uploaded anonymously to the BFF's
 * `/audio/upload-pending`, then the TOP frame — the creator's whole page, not
 * the iframe — navigates to the public prompt page with the pending id, where
 * phone OTP happens on our origin (useReplyDotSubmission.ts, embed path).
 *
 * Both halves are cross-origin moves a browser can refuse (CORS on the upload,
 * top navigation from a frame), which is why this runs in a real one.
 */
test('a recorded reply uploads and hands the visitor to the public prompt page', async ({ page }) => {
    // The handoff target is apps/public, which this suite does not run.
    await page.route(`${PUBLIC_ORIGIN}/**`, (route) =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><p>public prompt page</p>' }),
    );

    const frame = await embedOnHostPage(page);
    await expect(frame.getByRole('heading', { level: 1, name: SEED.audioPromptTitle })).toBeVisible();

    await frame.getByRole('button', { name: 'Start recording your reply' }).click();
    const stop = frame.getByRole('button', { name: 'Stop recording' });
    await expect(stop).toBeVisible();
    // Long enough for the recorder to have captured a chunk; a zero-length take
    // is a different (error) path.
    await page.waitForTimeout(1_500);
    await stop.click();

    const upload = page.waitForResponse((res) => res.url().includes('/api/v1/audio/upload-pending'));
    await frame.getByRole('button', { name: `Send reply to ${SEED.displayName}` }).click();
    expect((await upload).ok()).toBe(true);

    await page.waitForURL(
        new RegExp(`^${PUBLIC_ORIGIN}/@${SEED.handle}/${SEED.audioPrompt}\\?pending=pend_[\\w-]+$`),
    );
});
