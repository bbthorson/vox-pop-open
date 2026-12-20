// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
    ATMOSPHERE_POST_SCOPE,
    MAX_POST_GRAPHEMES,
    appendQueryParam,
    bskyPostWebUrl,
    buildLinkFacet,
    graphemeLength,
    isSafeReturnPath,
    parseAtUri,
} from './posting-scope';

describe('posting-scope helpers', () => {
    it('defines the narrow posting scope without uploadBlob RPC', () => {
        expect(ATMOSPHERE_POST_SCOPE).toContain('repo:app.bsky.feed.post?action=create&action=delete');
        expect(ATMOSPHERE_POST_SCOPE).toContain('blob:video/*');
        expect(ATMOSPHERE_POST_SCOPE).toContain('blob:text/vtt');
        expect(ATMOSPHERE_POST_SCOPE).not.toContain('rpc:com.atproto.repo.uploadBlob');
    });

    it('validates safe same-origin relative return paths', () => {
        expect(isSafeReturnPath('/settings/account')).toBe(true);
        expect(isSafeReturnPath('/prompts?tab=all&foo=1')).toBe(true);
        expect(isSafeReturnPath('//evil.example/x')).toBe(false);
        expect(isSafeReturnPath('https://evil.example/x')).toBe(false);
        expect(isSafeReturnPath('/ok\r\nSet-Cookie: bad')).toBe(false);
    });

    it('appends query params while preserving existing ones', () => {
        expect(appendQueryParam('/prompts?foo=1', 'atmosphere_posting', 'connected')).toBe(
            '/prompts?foo=1&atmosphere_posting=connected',
        );
        expect(appendQueryParam('https://evil.example', 'atmosphere_posting', 'connected')).toBe(
            '/?atmosphere_posting=connected',
        );
    });

    it('counts graphemes accurately for emoji and multi-byte text', () => {
        expect(graphemeLength('hello')).toBe(5);
        expect(graphemeLength('🎙️✨')).toBe(2);
        expect(graphemeLength('a'.repeat(MAX_POST_GRAPHEMES))).toBe(300);
    });

    it('builds UTF-8 byte-indexed link facets', () => {
        const url = 'https://voxpop.audio/@alice.bsky.social/abc';
        const text = `🎙️ Hi ${url}`;
        const facet = buildLinkFacet(text, url);
        expect(facet).not.toBeNull();
        const bytes = new TextEncoder().encode(text);
        const slice = new TextDecoder().decode(bytes.slice(facet!.index.byteStart, facet!.index.byteEnd));
        expect(slice).toBe(url);
        expect(buildLinkFacet('no link here', url)).toBeNull();
    });

    it('formats bsky web URLs and parses AT-URIs', () => {
        const uri = 'at://did:plc:abc123/app.bsky.feed.post/3xyz';
        expect(bskyPostWebUrl('alice.bsky.social', uri)).toBe(
            'https://bsky.app/profile/alice.bsky.social/post/3xyz',
        );
        expect(parseAtUri(uri)).toEqual({
            repo: 'did:plc:abc123',
            collection: 'app.bsky.feed.post',
            rkey: '3xyz',
        });
        expect(parseAtUri('not-an-at-uri')).toBeNull();
    });
});
