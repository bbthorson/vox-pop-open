import { test, expect, type Page } from '@playwright/test';

/**
 * The Relationships drill-in into a contact's own prompts
 * (`specs/drafts/relationship-prompt-depth.md` § 4), against the Antiphony stub,
 * whose fixture gives the seeded contact `janereplies` two prompts.
 *
 * In a real browser because the bug worth guarding is one jsdom cannot show:
 * at phone width the detail pane is a draggable framer-motion layer, and
 * swapping its content between drill-in levels once threw it off-screen
 * (`translateX(100%)`) while it was still "open", leaving the people list
 * showing. The URL and the DOM both looked right; only the geometry was wrong.
 */

const PERSON = '/?tab=relationships&person=janereplies';

/** On screen, not merely in the DOM: the pane's left edge is inside the viewport. */
async function expectOnScreen(page: Page, testId: string) {
    const panel = page.getByTestId(testId);
    await expect(panel).toBeVisible();
    await expect
        .poll(async () => {
            const box = await panel.boundingBox();
            const width = page.viewportSize()?.width ?? 0;
            return box !== null && box.x >= 0 && box.x < width - 50;
        })
        .toBe(true);
}

for (const [label, use] of [
    ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
    ['desktop', { viewport: { width: 1440, height: 900 } }],
] as const) {
    test.describe(`Relationships drill-in (${label})`, () => {
        test.use(use);

        test('walks person → their prompts → one prompt and back, one level at a time', async ({ page }) => {
            const login = await page.request.post('/api/auth/dev-login');
            expect(login.ok(), 'dev login failed').toBeTruthy();

            await page.goto(PERSON);
            await expectOnScreen(page, 'person-prompts-section');

            await page.getByTestId('person-prompts-see-all').click();
            await expect(page).toHaveURL(/view=prompts/);
            await expectOnScreen(page, 'person-prompts-panel');

            await page.getByTestId('person-prompts-panel').getByText('small kindness').click();
            await expect(page).toHaveURL(/theirPromptId=seed-jane-prompt-1/);
            await expectOnScreen(page, 'person-prompt-detail-panel');

            await page.goBack();
            await expect(page).not.toHaveURL(/theirPromptId/);
            await expectOnScreen(page, 'person-prompts-panel');

            await page.getByRole('button', { name: /^Back to / }).click();
            await expect(page).not.toHaveURL(/view=prompts/);
            await expectOnScreen(page, 'person-prompts-section');
        });
    });
}
