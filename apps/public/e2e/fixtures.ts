import { expect, type Page } from '@playwright/test';

/**
 * What `npm run seed:dev -w @vox-pop/api` (apps/vox-pop-api/scripts/seed-dev.ts)
 * and the Antiphony stub (apps/vox-pop-api/src/lib/antiphony-stub.ts) put in a
 * fresh e2e database. Change those and these move with them.
 */
export const SEED = {
    handle: 'devtester.test',
    /** The DID seed-dev links to the creator. */
    did: 'did:plc:devadmin00000000000000000',
    displayName: 'Dev Test User',
    /** A prompt with recorded audio: the Listen dot is live. */
    audioPrompt: 'seed-prompt-audio',
    audioPromptTitle: "What's the worst first-date story you can bear to share?",
} as const;

export const profilePath = () => `/@${SEED.handle}`;
export const promptPath = (id: string = SEED.audioPrompt) => `/@${SEED.handle}/${id}`;

/**
 * Navigate and wait for every React island to hydrate.
 *
 * Astro server-renders the islands, so the buttons are visible (and
 * clickable) before React has attached a single handler: a click in that
 * window does nothing and the spec waits out its timeout. Astro removes an
 * island's `ssr` attribute once it has hydrated, which is the signal here.
 */
export async function gotoHydrated(page: Page, path: string): Promise<void> {
    await page.goto(path);
    await expect(page.locator('astro-island[ssr]')).toHaveCount(0);
}
