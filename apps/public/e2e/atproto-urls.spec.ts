import { expect, test } from '@playwright/test';
import { SEED, promptPath } from './fixtures';

/**
 * Public URLs name the creator's atproto identity (since 2026-12-20,
 * specs/future/replier-atproto-identity.md § 7): their handle, or their DID,
 * which redirects to the handle. The Vox Pop handle no longer resolves.
 */
test.describe('atproto identity URLs', () => {
    test('a DID URL redirects permanently to the handle URL', async ({ request }) => {
        const res = await request.get(`/@${SEED.did}/${SEED.audioPrompt}`, { maxRedirects: 0 });
        expect(res.status()).toBe(308);
        expect(res.headers()['location']).toBe(promptPath());
    });

    test('an old Vox Pop handle is a 404', async ({ request }) => {
        const res = await request.get(`/@devtester/${SEED.audioPrompt}`, { maxRedirects: 0 });
        expect(res.status()).toBe(404);
    });

    test('oEmbed answers for a handle URL and points the embed at the handle', async ({ request, baseURL }) => {
        const res = await request.get('/api/oembed', {
            params: { url: `${baseURL}${promptPath()}`, format: 'json' },
        });
        expect(res.status()).toBe(200);
        const body = await res.json();
        expect(body.author_url).toMatch(new RegExp(`/@${SEED.handle.replace('.', '\\.')}$`));
        expect(body.html).toContain(`/${SEED.handle}/${SEED.audioPrompt}`);
    });
});
