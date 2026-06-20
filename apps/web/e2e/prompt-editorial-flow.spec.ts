import { test, expect } from '@playwright/test';

/**
 * End-to-end smoke of the editorial public prompt page.
 *
 * Requires the local Firebase emulator to be running with the seed fixture
 * applied. The easiest way is `npm run dev:full -w @vox-pop/web`, which boots
 * emulators + seed + Next in one command. Playwright's webServer config
 * reuses an already-running Next server on :3000.
 *
 * Verifies:
 *   - The prompt page renders the editorial hero (serif title + description
 *     + "A prompt from @handle" meta tag).
 *   - Both LISTEN and REPLY DotMark labels render.
 *   - ListenDot is present when the prompt has audio; the text-only
 *     fallback renders when it doesn't.
 *   - Structured-data JSON-LD is present and escapes `<` so the XSS
 *     defense added in packages/ui/src/lib/utils/json-ld.ts stays wired.
 *
 * Does not exercise the full record → auth → submit flow — that's a bigger
 * test with mic stubbing + phone OTP that belongs in its own spec.
 */
test.describe('Editorial prompt page', () => {
    test('renders the editorial hero + dot pair on an audio prompt', async ({ page }) => {
        await page.goto('/@devtester/seed-prompt-audio');

        // Hero — serif H1 carries the prompt title.
        await expect(
            page.getByRole('heading', {
                level: 1,
                name: "What's the worst first-date story you can bear to share?",
            })
        ).toBeVisible();

        // Description rendered as a lede below.
        await expect(
            page.getByText('Keep it short and weird. Bonus points for the recovery arc.')
        ).toBeVisible();

        // Creator meta tag above the hero.
        await expect(page.getByText('A prompt from @devtester')).toBeVisible();

        // DotMark labels on both dots.
        await expect(page.getByText('LISTEN', { exact: true })).toBeVisible();
        await expect(page.getByText('REPLY', { exact: true })).toBeVisible();

        // Share affordance — top-right floating button on the content area.
        // The label "Share" is hidden on narrow viewports (sm:inline), so
        // match by aria-label via role+name.
        await expect(
            page.getByRole('button', { name: 'Share this prompt' })
        ).toBeVisible();
    });

    test('shows the text-only fallback when the prompt has no audio', async ({ page }) => {
        await page.goto('/@devtester/seed-prompt-text-only');

        await expect(
            page.getByRole('heading', {
                level: 1,
                name: 'Tell me about the last song that made you cry.',
            })
        ).toBeVisible();

        // LISTEN side renders the text-only placeholder instead of a playable dot.
        await expect(page.getByText('Text-only prompt')).toBeVisible();

        // Reply side remains interactive.
        await expect(page.getByText('REPLY', { exact: true })).toBeVisible();
    });

    test('embeds escaped JSON-LD structured data', async ({ page }) => {
        await page.goto('/@devtester/seed-prompt-audio');

        const raw = await page
            .locator('script[type="application/ld+json"]')
            .first()
            .textContent();

        expect(raw).toBeTruthy();

        // `<` must be escaped to `\u003c` so user-controlled fields (title,
        // description, displayName) can't break out of the script tag.
        expect(raw).not.toMatch(/<\/script/);

        const parsed = JSON.parse(raw!);
        expect(parsed['@context']).toBe('https://schema.org');
        expect(parsed['@type']).toBe('Question');
        expect(parsed.name).toBe(
            "What's the worst first-date story you can bear to share?"
        );
        expect(parsed.author.url).toContain('/@devtester');
    });
});
