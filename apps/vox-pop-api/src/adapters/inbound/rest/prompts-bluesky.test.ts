import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { createPgHarness } from '../../outbound/postgres/testing/harness.js';
import { asUser } from '../../../testing/requests.js';

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());
vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const mockCheckOwnership = vi.fn();
vi.mock('../../../lib/prompt-ownership.js', () => ({
    checkPromptOwnership: (...args: unknown[]) => mockCheckOwnership(...args),
}));

const { app } = await import('../../../app.js');
const { getPromptAppState } = await import('../../outbound/postgres/prompt-app-state.js');
const { recordOrgPrompt } = await import('../../outbound/postgres/org-content.js');

const BODY = {
    postUri: 'at://did:plc:alice/app.bsky.feed.post/p1',
    postCid: 'bafy1',
    replyUri: 'at://did:plc:alice/app.bsky.feed.post/p2',
    replyCid: 'bafy2',
    did: 'did:plc:alice',
    postedAt: '2026-12-20T19:00:00.000Z',
};

afterAll(() => harness.close());

describe('/api/v1/prompts/{postId}/bluesky-post', () => {
    beforeEach(async () => {
        await harness.reset();
        vi.resetAllMocks();
        mockCheckOwnership.mockResolvedValue({ ok: true });
    });

    it('records, toggles showReplies, and clears a Bluesky post for the owner', async () => {
        const putRes = await app().request('/api/v1/prompts/p-123/bluesky-post', {
            method: 'PUT',
            headers: { ...asUser('u-alice'), 'content-type': 'application/json' },
            body: JSON.stringify(BODY),
        });
        expect(putRes.status).toBe(200);
        expect(await getPromptAppState('p-123')).toMatchObject({
            blueskyPost: { ...BODY, showReplies: true },
        });

        const patchRes = await app().request('/api/v1/prompts/p-123/bluesky-post', {
            method: 'PATCH',
            headers: { ...asUser('u-alice'), 'content-type': 'application/json' },
            body: JSON.stringify({ showReplies: false }),
        });
        expect(patchRes.status).toBe(200);
        expect((await getPromptAppState('p-123')).blueskyPost?.showReplies).toBe(false);

        const delRes = await app().request('/api/v1/prompts/p-123/bluesky-post', {
            method: 'DELETE',
            headers: asUser('u-alice'),
        });
        expect(delRes.status).toBe(200);
        expect((await getPromptAppState('p-123')).blueskyPost).toBeUndefined();
    });

    it('rejects org prompts with 403', async () => {
        await harness.db.query(
            `INSERT INTO organizations (id, name, slug, owner_id, created_at) VALUES ('org-1', 'Org 1', 'org-1', 'u-alice', now())`,
        );
        await recordOrgPrompt({ orgId: 'org-1', postId: 'p-org', authorUid: 'u-alice' });
        const putRes = await app().request('/api/v1/prompts/p-org/bluesky-post', {
            method: 'PUT',
            headers: { ...asUser('u-alice'), 'content-type': 'application/json' },
            body: JSON.stringify(BODY),
        });
        expect(putRes.status).toBe(403);
    });

    it('returns 403 when caller does not own the prompt', async () => {
        mockCheckOwnership.mockResolvedValue({ ok: false, reason: 'not_author', status: 403 });
        const putRes = await app().request('/api/v1/prompts/p-other/bluesky-post', {
            method: 'PUT',
            headers: { ...asUser('u-bob'), 'content-type': 'application/json' },
            body: JSON.stringify(BODY),
        });
        expect(putRes.status).toBe(403);
    });
});
