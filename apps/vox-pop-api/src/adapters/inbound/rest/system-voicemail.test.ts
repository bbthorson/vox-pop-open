import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Tests for `GET /api/v1/system/voicemail/routing` (Stream 4 F7 C) — the one
 * call an inbound channel makes to learn which of a user's prompts a caller can
 * reach.
 *
 * The logic worth pinning is the resolution ladder: configured default →
 * newest-prompt fallback → nothing. Getting that wrong either strands callers
 * on a dead prompt id or drops voicemail for every user who has never opened a
 * settings screen (which, today, is all of them).
 */

vi.mock('../../../lib/antiphony-client.js', () => ({
    callAntiphonyJson: vi.fn(),
}));

// Partial mock (spread the original) — a bare factory drops the module's
// non-function exports, and `EXTENSION_PATTERN` is read at MODULE scope by
// `voicemail-config.ts`, which `app.ts` imports alongside this router. Matches
// the pattern voicemail-config.test.ts already uses.
vi.mock('../../outbound/firebase/voicemail-routing.js', async (orig) => ({
    ...(await orig<typeof import('../../outbound/firebase/voicemail-routing.js')>()),
    getVoicemailRouting: vi.fn(),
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
const { getVoicemailRouting } = await import('../../outbound/firebase/voicemail-routing.js');

const SYSTEM_TOKEN = 'test-system-token-1234567890abcd'; // 32 chars
const sysAuth = { authorization: `Bearer ${SYSTEM_TOKEN}` };

/** A hydrated Antiphony post, as the route's `fetchPost` sees it. */
function post(id: string, over: Record<string, unknown> = {}) {
    return {
        uri: `at://did:plc:alice/dev.antiphony.audio.post/${id}`,
        cid: 'cid1',
        kind: 'prompt',
        authorId: 'owner',
        record: { text: `text of ${id}`, createdAt: new Date() },
        viewer: { isAuthor: true, canReply: true },
        ...over,
    };
}

const ok = (data: unknown) => ({ ok: true, status: 200, data });
const notFound = () => ({ ok: false, status: 404, errorBody: undefined });

const originalToken = process.env.SYSTEM_AUTH_TOKEN;
beforeEach(() => {
    vi.resetAllMocks();
    process.env.SYSTEM_AUTH_TOKEN = SYSTEM_TOKEN;
});
afterEach(() => {
    process.env.SYSTEM_AUTH_TOKEN = originalToken;
});

const call = (qs = '?uid=owner') =>
    app().request(`/api/v1/system/voicemail/routing${qs}`, { headers: sysAuth });

describe('GET /system/voicemail/routing', () => {
    it('401s without system-auth', async () => {
        vi.mocked(getVoicemailRouting).mockResolvedValue({ extensions: {} });
        const res = await app().request('/api/v1/system/voicemail/routing?uid=owner');
        expect(res.status).toBe(401);
    });

    it('400s without a uid', async () => {
        vi.mocked(getVoicemailRouting).mockResolvedValue({ extensions: {} });
        const res = await call('');
        expect(res.status).toBe(400);
    });

    it('returns the configured default prompt, with its title and signed audio url', async () => {
        vi.mocked(getVoicemailRouting).mockResolvedValue({
            defaultPromptId: 'p_default',
            extensions: {},
        });
        vi.mocked(callAntiphonyJson).mockResolvedValue(
            ok(
                post('p_default', {
                    record: { text: 'body', title: 'Ask me anything', createdAt: new Date() },
                    embed: { $type: 'dev.antiphony.embed.audio#view', url: 'https://signed/a.mp3' },
                }),
            ),
        );

        const res = await call();
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data.default).toEqual({
            postId: 'p_default',
            title: 'Ask me anything',
            audioUrl: 'https://signed/a.mp3',
        });
    });

    it('falls back to the newest prompt when no default is configured', async () => {
        vi.mocked(getVoicemailRouting).mockResolvedValue({ extensions: {} });
        vi.mocked(callAntiphonyJson).mockResolvedValue(ok({ items: [post('p_newest')] }));

        const res = await call();
        const body = await res.json();

        expect(body.data.default.postId).toBe('p_newest');
        // The fallback is the LIST query, not a by-id fetch.
        expect(vi.mocked(callAntiphonyJson).mock.calls[0][2]).toContain('/api/v1/posts?kind=prompt&limit=1');
    });

    it('falls back to the newest prompt when the configured default no longer resolves', async () => {
        vi.mocked(getVoicemailRouting).mockResolvedValue({
            defaultPromptId: 'p_deleted',
            extensions: {},
        });
        vi.mocked(callAntiphonyJson)
            .mockResolvedValueOnce(notFound()) // the configured default is gone
            .mockResolvedValueOnce(ok({ items: [post('p_newest')] }));

        const res = await call();
        const body = await res.json();

        // A dead pointer must not strand the caller on a prompt that no longer exists.
        expect(body.data.default.postId).toBe('p_newest');
    });

    it('returns null default when the user has no prompts at all', async () => {
        vi.mocked(getVoicemailRouting).mockResolvedValue({ extensions: {} });
        vi.mocked(callAntiphonyJson).mockResolvedValue(ok({ items: [] }));

        const res = await call();
        const body = await res.json();

        expect(body.data.default).toBeNull();
        expect(body.data.options).toEqual([]);
    });

    it('hydrates each extension into a menu option', async () => {
        vi.mocked(getVoicemailRouting).mockResolvedValue({
            defaultPromptId: 'p_default',
            extensions: { '101': 'p_one', '202': 'p_two' },
        });
        vi.mocked(callAntiphonyJson).mockImplementation(async (_c, _m, path: string) => {
            if (path.includes('p_default')) return ok(post('p_default'));
            if (path.includes('p_one')) return ok(post('p_one', { record: { text: 'One', createdAt: new Date() } }));
            if (path.includes('p_two')) return ok(post('p_two', { record: { text: 'Two', createdAt: new Date() } }));
            return notFound();
        });

        const res = await call();
        const body = await res.json();

        expect(body.data.options).toEqual([
            { extension: '101', postId: 'p_one', title: 'One' },
            { extension: '202', postId: 'p_two', title: 'Two' },
        ]);
    });

    it('drops a stale extension rather than failing the whole call', async () => {
        vi.mocked(getVoicemailRouting).mockResolvedValue({
            defaultPromptId: 'p_default',
            extensions: { '101': 'p_one', '999': 'p_deleted' },
        });
        vi.mocked(callAntiphonyJson).mockImplementation(async (_c, _m, path: string) => {
            if (path.includes('p_deleted')) return notFound();
            if (path.includes('p_default')) return ok(post('p_default'));
            return ok(post('p_one', { record: { text: 'One', createdAt: new Date() } }));
        });

        const res = await call();
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data.options).toHaveLength(1);
        expect(body.data.options[0].extension).toBe('101');
    });
});
