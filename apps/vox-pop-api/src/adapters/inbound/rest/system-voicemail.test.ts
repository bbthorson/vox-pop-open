import { describe, it, expect, vi, beforeEach } from 'vitest';
import { systemAuth } from '../../../testing/requests.js';
import { antiphonyError, antiphonyOk, makeAntiphonyPost } from '../../../testing/factories.js';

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
    getAntiphonyPost: vi.fn(),
    listAntiphonyPosts: vi.fn(),
}));

// Partial mock (spread the original) — a bare factory drops the module's
// non-function exports, and `EXTENSION_PATTERN` is read at MODULE scope by
// `voicemail-config.ts`, which `app.ts` imports alongside this router. Matches
// the pattern voicemail-config.test.ts already uses.
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    getVoicemailRouting: vi.fn(),
    getOrgPromptOwnerships: vi.fn(),
    getOrgPromptOwnership: async () => null,
    getOrgRemoteReply: async () => null,
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);


const { app } = await import('../../../app.js');
const { getAntiphonyPost, listAntiphonyPosts } = await import('../../../lib/antiphony-client.js');
const { getOrgPromptOwnerships, getVoicemailRouting } = await import('../../../lib/ports/bindings.js');

/** A hydrated Antiphony post, as the route's `fetchPost` sees it. */
const post = (id: string, over: Parameters<typeof makeAntiphonyPost>[0] = {}) => makeAntiphonyPost({ id, ...over });

let sysAuth: Record<string, string>;

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getOrgPromptOwnerships).mockResolvedValue(new Map());
    sysAuth = systemAuth();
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
        vi.mocked(getAntiphonyPost).mockResolvedValue(
            antiphonyOk(
                post('p_default', {
                    record: { text: 'body', title: 'Ask me anything', createdAt: '2026-06-01T00:00:00.000Z' },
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
        vi.mocked(listAntiphonyPosts).mockResolvedValue(antiphonyOk({ items: [post('p_newest')], nextCursor: null }));

        const res = await call();
        const body = await res.json();

        expect(body.data.default.postId).toBe('p_newest');
        // The fallback is the LIST query, not a by-id fetch.
        expect(listAntiphonyPosts).toHaveBeenCalledWith(expect.anything(), { kind: 'prompt', limit: 25 }, { actingActor: 'owner' });
    });

    it('falls back to the newest prompt when the configured default no longer resolves', async () => {
        vi.mocked(getVoicemailRouting).mockResolvedValue({
            defaultPromptId: 'p_deleted',
            extensions: {},
        });
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce(antiphonyError(404)); // the configured default is gone
        vi.mocked(listAntiphonyPosts).mockResolvedValueOnce(antiphonyOk({ items: [post('p_newest')], nextCursor: null }));

        const res = await call();
        const body = await res.json();

        // A dead pointer must not strand the caller on a prompt that no longer exists.
        expect(body.data.default.postId).toBe('p_newest');
    });

    it('returns null default when the user has no prompts at all', async () => {
        vi.mocked(getVoicemailRouting).mockResolvedValue({ extensions: {} });
        vi.mocked(listAntiphonyPosts).mockResolvedValue(antiphonyOk({ items: [], nextCursor: null }));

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
        vi.mocked(getAntiphonyPost).mockImplementation(async (_c, postId: string) => {
            if (postId === 'p_default') return antiphonyOk(post('p_default'));
            if (postId === 'p_one') return antiphonyOk(post('p_one', { record: { text: 'One', createdAt: '2026-06-01T00:00:00.000Z' } }));
            if (postId === 'p_two') return antiphonyOk(post('p_two', { record: { text: 'Two', createdAt: '2026-06-01T00:00:00.000Z' } }));
            return antiphonyError(404);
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
        vi.mocked(getAntiphonyPost).mockImplementation(async (_c, postId: string) => {
            if (postId === 'p_deleted') return antiphonyError(404);
            if (postId === 'p_default') return antiphonyOk(post('p_default'));
            return antiphonyOk(post('p_one', { record: { text: 'One', createdAt: '2026-06-01T00:00:00.000Z' } }));
        });

        const res = await call();
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data.options).toHaveLength(1);
        expect(body.data.options[0].extension).toBe('101');
    });
});
