import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono, type Context } from 'hono';

/**
 * Who hears an org prompt's replies, and who manages an org prompt
 * (`specs/organizations.md` § 3, decided 2026-12-15).
 */

vi.mock('./antiphony-client.js', () => ({ getAntiphonyPost: vi.fn() }));
vi.mock('./ports/bindings.js', () => ({ getOrgPromptOwnership: vi.fn(), getOrgRemoteReply: async () => null }));
vi.mock('./ports/bindings-identity.js', () => ({ organizationService: { getMemberRole: vi.fn() } }));

const { resolveReplyAccess, canHearReplies, checkPromptManagement } = await import('./reply-access.js');
const { getAntiphonyPost } = await import('./antiphony-client.js');
const { getOrgPromptOwnership } = await import('./ports/bindings.js');
const { organizationService } = await import('./ports/bindings-identity.js');

const c = await (async () => {
    const app = new Hono();
    let captured: Context | undefined;
    app.get('/', (ctx) => {
        captured = ctx;
        return ctx.text('');
    });
    await app.request('/');
    if (!captured) throw new Error('no context captured');
    return captured;
})();

const post = (kind: 'prompt' | 'reply', isAuthor: boolean) => ({
    uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/p1',
    cid: 'c-p1',
    kind,
    authorId: 'recorder',
    record: { text: 'q', createdAt: new Date('2026-12-15T00:00:00.000Z') },
    viewer: { isAuthor, canReply: !isAuthor },
});

beforeEach(() => vi.resetAllMocks());

describe('resolveReplyAccess', () => {
    it("is the author's without asking the org", async () => {
        expect(await resolveReplyAccess(post('prompt', true), 'recorder')).toEqual({ level: 'author' });
        expect(getOrgPromptOwnership).not.toHaveBeenCalled();
    });

    it("lets in a member of the prompt's org, whatever their role", async () => {
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'recorder' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');

        const access = await resolveReplyAccess(post('prompt', false), 'teammate');

        expect(access).toEqual({ level: 'org-member', orgId: 'org-1', role: 'member' });
        expect(canHearReplies(access)).toBe(true);
        expect(getOrgPromptOwnership).toHaveBeenCalledWith('p1');
    });

    it('shuts out a non-member, and anyone on a personal prompt', async () => {
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'recorder' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);
        expect(canHearReplies(await resolveReplyAccess(post('prompt', false), 'stranger'))).toBe(false);

        vi.mocked(getOrgPromptOwnership).mockResolvedValue(null);
        expect(canHearReplies(await resolveReplyAccess(post('prompt', false), 'stranger'))).toBe(false);
    });

    it('never treats a reply as an org prompt', async () => {
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'recorder' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('owner');

        expect(await resolveReplyAccess(post('reply', false), 'teammate')).toEqual({ level: 'none' });
        expect(getOrgPromptOwnership).not.toHaveBeenCalled();
    });
});

describe('checkPromptManagement', () => {
    const reads = (data: ReturnType<typeof post>) =>
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: true, status: 200, data });

    it('lets the author manage a personal prompt', async () => {
        reads(post('prompt', true));
        vi.mocked(getOrgPromptOwnership).mockResolvedValue(null);

        const result = await checkPromptManagement(c, 'p1', 'recorder');

        expect(result).toMatchObject({ ok: true, isAuthor: true, org: null });
    });

    it.each(['owner', 'admin'] as const)("lets an org %s manage a teammate's org prompt", async (role) => {
        reads(post('prompt', false));
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'recorder' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(role);

        const result = await checkPromptManagement(c, 'p1', 'boss');

        expect(result).toMatchObject({ ok: true, isAuthor: false, org: { orgId: 'org-1', role } });
    });

    it("403s a plain member on a teammate's org prompt", async () => {
        reads(post('prompt', false));
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'recorder' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');

        expect(await checkPromptManagement(c, 'p1', 'teammate')).toEqual({ ok: false, status: 403, reason: 'not_author' });
    });

    it('404s what Antiphony cannot find, and 400s a reply its author names', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue({ ok: false, status: 404 });
        expect(await checkPromptManagement(c, 'gone', 'recorder')).toEqual({ ok: false, status: 404, reason: 'not_found' });

        reads(post('reply', true));
        expect(await checkPromptManagement(c, 'r1', 'recorder')).toEqual({ ok: false, status: 400, reason: 'not_a_prompt' });
    });
});
