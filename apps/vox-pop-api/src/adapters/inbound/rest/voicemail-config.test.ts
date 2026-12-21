import { describe, it, expect, vi, beforeEach } from 'vitest';
import { asUser, jsonRequest } from '../../../testing/requests.js';
import { antiphonyError, antiphonyOk, makeAntiphonyPost } from '../../../testing/factories.js';

/**
 * Tests for `/api/v1/users/me/voicemail` (Stream 4 F7 C) — the owner's voicemail
 * routing config.
 *
 * The load-bearing property here is **ownership**: without it, anyone could
 * point their default prompt (or an extension) at a stranger's post and quietly
 * receive callers into someone else's thread. Every write is checked against
 * Antiphony's `viewer.isAuthor` on the target, and these tests exist mostly to
 * make sure that check can't be removed without something going red.
 */

vi.mock('../../../lib/antiphony-client.js', () => ({
    getAntiphonyPost: vi.fn(),
}));

vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    getVoicemailRouting: vi.fn(),
    setDefaultPrompt: vi.fn(),
    setPromptExtension: vi.fn(),
    getOrgPromptOwnership: async () => null,
    getOrgRemoteReply: async () => null,
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);


const { app } = await import('../../../app.js');
const { getAntiphonyPost } = await import('../../../lib/antiphony-client.js');
const routing = await import('../../../lib/ports/bindings.js');
const { ExtensionTakenError } = await import('../../../lib/ports/bindings.js');

const VIEWER = 'uid_owner';

/** Antiphony's answer for a post the viewer does/doesn't own. */
function postOwnedBy(isAuthor: boolean, kind: 'prompt' | 'reply' = 'prompt') {
    return antiphonyOk(
        makeAntiphonyPost({
            kind,
            authorId: isAuthor ? VIEWER : 'someone_else',
            record: { text: 'hi', createdAt: '2026-06-01T00:00:00.000Z' },
            viewer: { isAuthor, canReply: true },
        }),
    );
}

const put = (path: string, body: unknown) =>
    app().request(`/api/v1/users/me/voicemail${path}`, jsonRequest('PUT', body, asUser(VIEWER)));

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(routing.getVoicemailRouting).mockResolvedValue({ extensions: {} });
});

describe('PUT /users/me/voicemail/default', () => {
    it('401s when unauthenticated', async () => {
        const res = await app().request('/api/v1/users/me/voicemail/default', jsonRequest('PUT', { promptId: 'p1' }));
        expect(res.status).toBe(401);
        expect(routing.setDefaultPrompt).not.toHaveBeenCalled();
    });

    it('sets the default to a prompt the viewer owns', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue(postOwnedBy(true));

        const res = await put('/default', { promptId: 'p1' });

        expect(res.status).toBe(200);
        expect(routing.setDefaultPrompt).toHaveBeenCalledWith(VIEWER, 'p1');
    });

    it("403s — and writes nothing — when the prompt is someone else's", async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue(postOwnedBy(false));

        const res = await put('/default', { promptId: 'p1' });

        expect(res.status).toBe(403);
        expect(routing.setDefaultPrompt).not.toHaveBeenCalled();
    });

    it('404s when the prompt does not exist', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue(antiphonyError(404));

        const res = await put('/default', { promptId: 'nope' });

        expect(res.status).toBe(404);
        expect(routing.setDefaultPrompt).not.toHaveBeenCalled();
    });

    it('clears the default with null (reverting to the newest-prompt fallback), no ownership check needed', async () => {
        const res = await put('/default', { promptId: null });

        expect(res.status).toBe(200);
        expect(routing.setDefaultPrompt).toHaveBeenCalledWith(VIEWER, null);
        expect(getAntiphonyPost).not.toHaveBeenCalled();
    });
});

describe('PUT /users/me/voicemail/extension', () => {
    it('assigns an extension to an owned prompt', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue(postOwnedBy(true));

        const res = await put('/extension', { promptId: 'p1', extension: '101' });

        expect(res.status).toBe(200);
        expect(routing.setPromptExtension).toHaveBeenCalledWith(VIEWER, 'p1', '101');
    });

    it("403s when the prompt isn't the viewer's", async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue(postOwnedBy(false));

        const res = await put('/extension', { promptId: 'p1', extension: '101' });

        expect(res.status).toBe(403);
        expect(routing.setPromptExtension).not.toHaveBeenCalled();
    });

    it('400s on a reply — a voicemail can only answer a prompt', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue(postOwnedBy(true, 'reply'));

        const res = await put('/extension', { promptId: 'p1', extension: '101' });

        expect(res.status).toBe(400);
        expect(routing.setPromptExtension).not.toHaveBeenCalled();
    });

    it('400s on a non-numeric extension — the caller can only dial digits', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue(postOwnedBy(true));

        const res = await put('/extension', { promptId: 'p1', extension: 'abc' });

        expect(res.status).toBe(400);
        expect(routing.setPromptExtension).not.toHaveBeenCalled();
    });

    it('409s when the extension already answers for another prompt', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue(postOwnedBy(true));
        vi.mocked(routing.setPromptExtension).mockRejectedValue(new ExtensionTakenError('101'));

        const res = await put('/extension', { promptId: 'p1', extension: '101' });

        expect(res.status).toBe(409);
    });

    it('clears a prompt\'s extension with null', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue(postOwnedBy(true));

        const res = await put('/extension', { promptId: 'p1', extension: null });

        expect(res.status).toBe(200);
        expect(routing.setPromptExtension).toHaveBeenCalledWith(VIEWER, 'p1', null);
    });
});
