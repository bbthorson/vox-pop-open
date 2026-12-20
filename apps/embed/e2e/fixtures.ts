import type { FrameLocator, Page } from '@playwright/test';

/**
 * What `npm run seed:dev -w @vox-pop/api` (apps/vox-pop-api/scripts/seed-dev.ts)
 * and the Antiphony stub (apps/vox-pop-api/src/lib/antiphony-stub.ts) put in a
 * fresh e2e database. Change those and these move with them.
 */
export const SEED = {
    handle: 'devtester.test',
    /** The DID seed-dev links to the creator; an embed may name it instead. */
    did: 'did:plc:devadmin00000000000000000',
    displayName: 'Dev Test User',
    audioPrompt: 'seed-prompt-audio',
    audioPromptTitle: "What's the worst first-date story you can bear to share?",
} as const;

export const EMBED_ORIGIN = 'http://localhost:5173';
/** The apps/public origin a reply hands off to (VITE_HOST_APP_BASE_URL). */
export const PUBLIC_ORIGIN = 'http://localhost:3002';
/**
 * The creator's site. A different port from the embed, so the iframe is
 * cross-origin as it is in production. Served by `page.route`; nothing listens.
 */
export const HOST_ORIGIN = 'http://localhost:4173';

/** The width range the embed is built for (EmbedPrompt.tsx), at the snippet's height. */
export const FRAME_SIZES = [
    { width: 340, height: 600 },
    { width: 400, height: 600 },
    { width: 480, height: 600 },
] as const;

export const FRAME_TITLE = 'Vox Pop prompt';

/**
 * Put the embed on a stand-in creator page, the way the published snippet
 * does (apps/public/src/pages/developers/embed.astro), and return the frame.
 */
export async function embedOnHostPage(
    page: Page,
    {
        path = `/${SEED.handle}/${SEED.audioPrompt}`,
        width = 400,
        height = 600,
    }: { path?: string; width?: number; height?: number } = {},
): Promise<FrameLocator> {
    await page.route(`${HOST_ORIGIN}/**`, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html>
<html><body style="margin:0">
<iframe title="${FRAME_TITLE}" src="${EMBED_ORIGIN}${path}"
  width="${width}" height="${height}"
  allow="microphone; screen-wake-lock"
  style="border: 0"></iframe>
</body></html>`,
        }),
    );
    await page.goto(`${HOST_ORIGIN}/`);
    return page.frameLocator(`iframe[title="${FRAME_TITLE}"]`);
}
