import { describe, it, expect, vi, beforeEach } from 'vitest';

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
    callAntiphonyJson: vi.fn(),
}));

vi.mock('../../outbound/firebase/voicemail-routing.js', async (orig) => ({
    ...(await orig<typeof import('../../outbound/firebase/voicemail-routing.js')>()),
    getVoicemailRouting: vi.fn(),
    setDefaultPrompt: vi.fn(),
    setPromptExtension: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({ collection: () => ({ doc: () => ({}) }) }),
    getAdmin: () => ({}),
    getAdminAuth: () => ({}),
    isUsingEmulator: () => false,
}));

process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const { callAntiphonyJson } = await import('../../../lib/antiphony-client.js');
const { sessionVerifier } = await import('../../../lib/auth/session-verifier.js');
const routing = await import('../../outbound/firebase/voicemail-routing.js');
const { ExtensionTakenError } = await import('../../outbound/firebase/voicemail-routing.js');

const VIEWER = 'uid_owner';
const authed = { authorization: 'Bearer id-token' };

/** Antiphony's answer for a post the viewer does/doesn't own. */
function postOwnedBy(isAuthor: boolean, kind: 'prompt' | 'reply' = 'prompt') {
    return {
        ok: true,
        status: 200,
        data: {
            uri: 'at://did:plc:x/dev.antiphony.audio.post/p1',
            cid: 'c1',
            kind,
            authorId: isAuthor ? VIEWER : 'someone_else',
            record: { text: 'hi', createdAt: new Date() },
            viewer: { isAuthor, canReply: true },
        },
    };
}

const put = (path: string, body: unknown) =>
    app().request(`/api/v1/users/me/voicemail${path}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', ...authed },
        body: JSON.stringify(body),
    });

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: VIEWER, audience: 'creator' });
    vi.mocked(routing.getVoicemailRouting).mockResolvedValue({ extensions: {} });
});

describe('PUT /users/me/voicemail/default', () => {
    it('401s when unauthenticated', async () => {
        const res = await app().request('/api/v1/users/me/voicemail/default', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ promptId: 'p1' }),
        });
        expect(res.status).toBe(401);
        expect(routing.setDefaultPrompt).not.toHaveBeenCalled();
    });

    it('sets the default to a prompt the viewer owns', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(postOwnedBy(true));

        const res = await put('/default', { promptId: 'p1' });

        expect(res.status).toBe(200);
        expect(routing.setDefaultPrompt).toHaveBeenCalledWith(VIEWER, 'p1');
    });

    it("403s — and writes nothing — when the prompt is someone else's", async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(postOwnedBy(false));

        const res = await put('/default', { promptId: 'p1' });

        expect(res.status).toBe(403);
        expect(routing.setDefaultPrompt).not.toHaveBeenCalled();
    });

    it('404s when the prompt does not exist', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue({ ok: false, status: 404, errorBody: undefined });

        const res = await put('/default', { promptId: 'nope' });

        expect(res.status).toBe(404);
        expect(routing.setDefaultPrompt).not.toHaveBeenCalled();
    });

    it('clears the default with null (reverting to the newest-prompt fallback), no ownership check needed', async () => {
        const res = await put('/default', { promptId: null });

        expect(res.status).toBe(200);
        expect(routing.setDefaultPrompt).toHaveBeenCalledWith(VIEWER, null);
        expect(callAntiphonyJson).not.toHaveBeenCalled();
    });
});

describe('PUT /users/me/voicemail/extension', () => {
    it('assigns an extension to an owned prompt', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(postOwnedBy(true));

        const res = await put('/extension', { promptId: 'p1', extension: '101' });

        expect(res.status).toBe(200);
        expect(routing.setPromptExtension).toHaveBeenCalledWith(VIEWER, 'p1', '101');
    });

    it("403s when the prompt isn't the viewer's", async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(postOwnedBy(false));

        const res = await put('/extension', { promptId: 'p1', extension: '101' });

        expect(res.status).toBe(403);
        expect(routing.setPromptExtension).not.toHaveBeenCalled();
    });

    it('400s on a reply — a voicemail can only answer a prompt', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(postOwnedBy(true, 'reply'));

        const res = await put('/extension', { promptId: 'p1', extension: '101' });

        expect(res.status).toBe(400);
        expect(routing.setPromptExtension).not.toHaveBeenCalled();
    });

    it('400s on a non-numeric extension — the caller can only dial digits', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(postOwnedBy(true));

        const res = await put('/extension', { promptId: 'p1', extension: 'abc' });

        expect(res.status).toBe(400);
        expect(routing.setPromptExtension).not.toHaveBeenCalled();
    });

    it('409s when the extension already answers for another prompt', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(postOwnedBy(true));
        vi.mocked(routing.setPromptExtension).mockRejectedValue(new ExtensionTakenError('101'));

        const res = await put('/extension', { promptId: 'p1', extension: '101' });

        expect(res.status).toBe(409);
    });

    it('clears a prompt\'s extension with null', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue(postOwnedBy(true));

        const res = await put('/extension', { promptId: 'p1', extension: null });

        expect(res.status).toBe(200);
        expect(routing.setPromptExtension).toHaveBeenCalledWith(VIEWER, 'p1', null);
    });
});
