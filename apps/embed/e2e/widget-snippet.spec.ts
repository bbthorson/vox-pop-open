import { expect, test } from '@playwright/test';
import { promptEmbedCode } from '../../../packages/shared/types/prompt-share';
import { EMBED_ORIGIN, HOST_ORIGIN, SEED } from './fixtures';

/**
 * The snippet a creator copies — the `widget.js` script and the
 * `<vox-pop-prompt>` element — built by the same function the Share dialog,
 * the settings page and the developer guide use. The other specs frame the
 * embed by hand; this one is the path a creator's page actually takes.
 */
for (const [label, handle] of [
    ['atproto handle', SEED.handle],
    ['DID', SEED.did],
] as const) {
    test(`the published snippet shows the prompt when it names the creator by ${label}`, async ({ page }) => {
        const snippet = promptEmbedCode({ handle, promptId: SEED.audioPrompt }, EMBED_ORIGIN);
        await page.route(`${HOST_ORIGIN}/**`, (route) =>
            route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>${snippet}</body></html>` }),
        );
        await page.goto(`${HOST_ORIGIN}/`);

        const frame = page.frameLocator('vox-pop-prompt iframe');
        await expect(frame.getByRole('heading', { level: 1, name: SEED.audioPromptTitle })).toBeVisible();
        await expect(frame.getByText(`@${SEED.handle}`)).toBeVisible();
    });
}
