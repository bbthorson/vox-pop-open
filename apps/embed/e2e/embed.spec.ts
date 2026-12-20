import { expect, test } from '@playwright/test';
import { FRAME_SIZES, FRAME_TITLE, SEED, embedOnHostPage } from './fixtures';

test.describe('embed in a creator page', () => {
    test('shows the prompt, the creator handle and both dots', async ({ page }) => {
        const frame = await embedOnHostPage(page);
        await expect(frame.getByRole('heading', { level: 1, name: SEED.audioPromptTitle })).toBeVisible();
        await expect(frame.getByText(`@${SEED.handle}`)).toBeVisible();
        await expect(frame.getByRole('button', { name: 'Play prompt audio' })).toBeVisible();
        await expect(frame.getByRole('button', { name: 'Start recording your reply' })).toBeVisible();
    });

    // The widget is chrome-less and `overflow-hidden`, so whatever does not
    // fit in the creator's iframe is simply gone — there is no scrolling to it.
    for (const size of FRAME_SIZES) {
        test(`both dots and the title fit in a ${size.width}×${size.height} frame`, async ({ page }) => {
            const frame = await embedOnHostPage(page, size);
            const iframe = (await page.locator(`iframe[title="${FRAME_TITLE}"]`).boundingBox())!;

            const inside = async (name: string, box: { x: number; y: number; width: number; height: number } | null) => {
                expect(box, `${name} has no layout box`).not.toBeNull();
                expect(box!.x, `${name} left edge`).toBeGreaterThanOrEqual(iframe.x);
                expect(box!.y, `${name} top edge`).toBeGreaterThanOrEqual(iframe.y);
                expect(box!.x + box!.width, `${name} right edge`).toBeLessThanOrEqual(iframe.x + iframe.width);
                expect(box!.y + box!.height, `${name} bottom edge`).toBeLessThanOrEqual(iframe.y + iframe.height);
            };

            const title = frame.getByRole('heading', { level: 1 });
            await expect(title).toBeVisible();
            await inside('title', await title.boundingBox());
            await inside('Listen', await frame.getByRole('button', { name: 'Play prompt audio' }).boundingBox());
            await inside('Reply', await frame.getByRole('button', { name: 'Start recording your reply' }).boundingBox());
        });
    }

    // Embeds name the creator's atproto identity since 2026-12-20. A DID never
    // changes, so it is the link that survives a handle change.
    test('an embed that names the creator by DID shows their handle', async ({ page }) => {
        const frame = await embedOnHostPage(page, { path: `/@${SEED.did}/${SEED.audioPrompt}` });
        await expect(frame.getByRole('heading', { level: 1, name: SEED.audioPromptTitle })).toBeVisible();
        await expect(frame.getByText(`@${SEED.handle}`)).toBeVisible();
    });

    test('an old Vox Pop handle no longer resolves', async ({ page }) => {
        const frame = await embedOnHostPage(page, { path: `/@devtester/${SEED.audioPrompt}` });
        await expect(frame.getByRole('heading', { level: 1, name: SEED.audioPromptTitle })).toHaveCount(0);
        await expect(frame.getByText(/not found/i)).toBeVisible();
    });

    test('an unknown prompt says so', async ({ page }) => {
        const frame = await embedOnHostPage(page, { path: `/${SEED.handle}/no-such-prompt` });
        await expect(frame.getByText('Prompt not found.')).toBeVisible();
    });

    test('a malformed embed URL explains the expected shape', async ({ page }) => {
        const frame = await embedOnHostPage(page, { path: `/${SEED.handle}` });
        await expect(frame.getByText(/Embed URLs look like \/@handle\/promptId/)).toBeVisible();
    });
});
