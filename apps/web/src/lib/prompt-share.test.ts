// @vitest-environment node
import { describe, it, expect } from 'vitest';
import type { PromptView } from 'shared/types/views';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { canSharePrompt, promptPublicUrl } from './prompt-share';

/**
 * The regression these pin: a share link built from `author.id`.
 *
 * `shareTarget` used to fall back `author.handle || author.id`, and because the
 * BFF did not hydrate prompt authors, the fallback fired on every prompt. Every
 * published link was `/@<uid>/<postId>` — a shape `GET /api/v1/resolve/:handle`
 * has no branch for, so the public page 404'd, the OG card fell back and the
 * oEmbed lookup missed. Shared links are the product's primary distribution
 * surface, so "no prompt link has ever unfurled" was the actual blast radius.
 */
function promptWith(author: PromptView['author']): PromptView {
    return {
        author,
        record: { id: 'p1', title: 'What should we build next?' },
    } as PromptView;
}

describe('promptPublicUrl', () => {
    it('builds the link from the handle', () => {
        const url = promptPublicUrl(promptWith({ id: 'u-1', handle: 'brad' } as PromptView['author']));

        expect(url).toBe(`${APP_CONFIG.PUBLIC_BASE_URL}/@brad/p1`);
    });

    it('never falls back to the author id', () => {
        const url = promptPublicUrl(promptWith({ id: 'u-1' } as PromptView['author']));

        // The point is the absence. A uid in this position is a dead link, and
        // one that looks plausible enough to paste somewhere permanent.
        expect(url).not.toContain('u-1');
    });
});

describe('canSharePrompt', () => {
    it('is true once the author carries a handle', () => {
        expect(canSharePrompt(promptWith({ id: 'u-1', handle: 'brad' } as PromptView['author']))).toBe(true);
    });

    it('is false for a handle-less author, so the UI can offer the fix', () => {
        expect(canSharePrompt(promptWith({ id: 'u-1' } as PromptView['author']))).toBe(false);
    });
});
