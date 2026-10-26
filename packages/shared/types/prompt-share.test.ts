import { describe, it, expect } from 'vitest';
import {
    normalizeShareHandle,
    promptEmbedCode,
    promptPublicUrl,
    promptShareMessage,
    publicProfileUrl,
    PROMPT_SHARE_FALLBACK_TITLE,
    PROMPT_SHARE_TEXT,
    WIDGET_SCRIPT,
    WIDGET_TAG,
    type PromptShareTarget,
} from './prompt-share';

/**
 * These pin the *link format*, which is the whole reason the module exists:
 * apps/web and apps/mobile both build share links from here, and a change to
 * the shape below breaks every link a creator has already published. It is a
 * URL contract with apps/public's route table, not an implementation detail.
 */

const target: PromptShareTarget = {
    handle: 'devtester',
    promptId: 'abc123',
    title: 'What did you think?',
};
const BASE = 'https://voxpop.audio';

describe('normalizeShareHandle', () => {
    it('strips exactly one leading @', () => {
        expect(normalizeShareHandle('@devtester')).toBe('devtester');
        expect(normalizeShareHandle('devtester')).toBe('devtester');
    });

    it('leaves an interior @ alone — a domain handle is legitimate', () => {
        expect(normalizeShareHandle('@me.bsky.social')).toBe('me.bsky.social');
    });
});

describe('publicProfileUrl', () => {
    it('builds the /@handle link on the public base, without a doubled @ or slash', () => {
        expect(publicProfileUrl('devtester', BASE)).toBe('https://voxpop.audio/@devtester');
        expect(publicProfileUrl('@devtester', 'https://voxpop.audio/')).toBe('https://voxpop.audio/@devtester');
    });
});

describe('promptPublicUrl', () => {
    it('builds the canonical /@handle/promptId link', () => {
        expect(promptPublicUrl(target, BASE)).toBe('https://voxpop.audio/@devtester/abc123');
    });

    it('does not double the @ when the handle already carries one', () => {
        expect(promptPublicUrl({ ...target, handle: '@devtester' }, BASE)).toBe(
            'https://voxpop.audio/@devtester/abc123',
        );
    });

    it('tolerates a trailing slash on the base — a stray one in an env var 404s', () => {
        expect(promptPublicUrl(target, 'https://voxpop.audio/')).toBe(
            'https://voxpop.audio/@devtester/abc123',
        );
        expect(promptPublicUrl(target, 'https://voxpop.audio///')).toBe(
            'https://voxpop.audio/@devtester/abc123',
        );
    });

    it('honours a non-default base, which is what makes it shareable between clients', () => {
        expect(promptPublicUrl(target, 'http://192.168.1.10:4321')).toBe(
            'http://192.168.1.10:4321/@devtester/abc123',
        );
    });
});

describe('promptEmbedCode', () => {
    /**
     * The embed origin, deliberately different from `BASE` (the apex) so a
     * regression that swaps the two is visible rather than a no-op.
     */
    const EMBED_BASE = 'https://embed.voxpop.audio';

    it('names the script and element apps/embed registers', () => {
        const snippet = promptEmbedCode(target, EMBED_BASE);
        expect(snippet).toContain(`src="https://embed.voxpop.audio/${WIDGET_SCRIPT}"`);
        expect(snippet).toContain(`<${WIDGET_TAG} `);
        expect(snippet).toContain(`</${WIDGET_TAG}>`);
        expect(snippet).toContain('handle="devtester"');
        expect(snippet).toContain('prompt-id="abc123"');
    });

    it('points the script at the embed origin, never the public apex', () => {
        // The regression this pins shipped: the snippet was built off
        // PUBLIC_BASE_URL, which 404s (apps/public serves no widget.js) and
        // then refuses to frame (`frame-ancestors 'none'`). Both failures are
        // invisible from inside the product — the landing page's live demo
        // uses the embed origin directly and always worked.
        const snippet = promptEmbedCode(target, EMBED_BASE);
        expect(snippet).not.toContain(`src="${BASE}/`);
        expect(snippet).toContain(`src="${EMBED_BASE}/`);
    });

    it('escapes attribute values — this is pasted into third-party HTML', () => {
        const snippet = promptEmbedCode(
            { handle: 'a"><script>x</script>', promptId: "b'&<>" },
            EMBED_BASE,
        );
        expect(snippet).not.toContain('<script>x');
        expect(snippet).toContain('&quot;');
        expect(snippet).toContain('&lt;');
        expect(snippet).toContain('&#39;');
        expect(snippet).toContain('&amp;');
    });
});

describe('promptShareMessage', () => {
    it('carries the title, the standard body, and the link', () => {
        expect(promptShareMessage(target, BASE)).toEqual({
            title: 'What did you think?',
            text: PROMPT_SHARE_TEXT,
            url: 'https://voxpop.audio/@devtester/abc123',
        });
    });

    it('falls back for an audio-only prompt, which legitimately has no title', () => {
        expect(promptShareMessage({ handle: 'devtester', promptId: 'abc123' }, BASE).title).toBe(
            PROMPT_SHARE_FALLBACK_TITLE,
        );
    });

    it('treats a whitespace-only title as absent', () => {
        expect(
            promptShareMessage({ ...target, title: '   ' }, BASE).title,
        ).toBe(PROMPT_SHARE_FALLBACK_TITLE);
    });
});
