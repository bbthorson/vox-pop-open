import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('./ports/bindings.js')>()),
    loadUserProfiles: vi.fn(),
}));

const { loadUserProfiles } = await import('./ports/bindings.js');
const { resolvePromptAuthors, unknownPromptAuthor } = await import('./prompt-author.js');

beforeEach(() => {
    vi.resetAllMocks();
});

/**
 * The two properties that matter here are the handle surviving and the PII not.
 *
 * The first is the whole reason the module exists: without a handle on the
 * composed author, `apps/web`'s share link falls back to the uid and produces
 * `/@<uid>/<postId>`, which `GET /api/v1/resolve/:handle` cannot resolve — so
 * the public page 404s and neither the OG card nor the oEmbed unfurl renders.
 *
 * The second is what makes it safe to compose onto a public artifact at all.
 */
describe('resolvePromptAuthors', () => {
    it('keeps the handle — the field every share link is built from', async () => {
        vi.mocked(loadUserProfiles).mockResolvedValue(
            new Map([['u-1', { id: 'u-1', handle: 'brad', displayName: 'Brad' }]]) as never,
        );

        const authors = await resolvePromptAuthors(['u-1']);

        expect(authors.get('u-1')).toMatchObject({ id: 'u-1', handle: 'brad', displayName: 'Brad' });
    });

    it('strips PII, because a prompt is a public artifact', async () => {
        vi.mocked(loadUserProfiles).mockResolvedValue(
            new Map([
                ['u-1', { id: 'u-1', handle: 'brad', phoneNumber: '+15550100', email: 'b@example.com' }],
            ]) as never,
        );

        const author = await resolvePromptAuthors(['u-1']).then((m) => m.get('u-1'));

        // Not gated on a viewer tier — dropped outright. The capture page, the
        // OG renderer and the oEmbed route all read this with no session at all,
        // so there is no reader for whom the phone number is appropriate.
        expect(author).not.toHaveProperty('phoneNumber');
        expect(author).not.toHaveProperty('email');
    });

    it('batches the whole page into one profile read', async () => {
        vi.mocked(loadUserProfiles).mockResolvedValue(new Map() as never);

        await resolvePromptAuthors(['u-1', 'u-2', 'u-1']);

        // One call with every id, not one call per prompt — the N+1 the
        // hydration rule in CLAUDE.md names.
        expect(loadUserProfiles).toHaveBeenCalledTimes(1);
        expect(loadUserProfiles).toHaveBeenCalledWith(['u-1', 'u-2', 'u-1']);
    });

    it('omits an author with no users row rather than inventing one', async () => {
        vi.mocked(loadUserProfiles).mockResolvedValue(new Map() as never);

        expect((await resolvePromptAuthors(['ghost'])).has('ghost')).toBe(false);
    });
});

describe('unknownPromptAuthor', () => {
    it('degrades to the id-only profile clients already handled', () => {
        // A deactivated account still has readable prompts — the post is
        // Antiphony's and does not vanish with the profile row.
        expect(unknownPromptAuthor('ghost')).toMatchObject({ id: 'ghost' });
        expect(unknownPromptAuthor('ghost').handle).toBeUndefined();
    });
});
