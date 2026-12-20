/**
 * Shared constants and pure helpers for Atmosphere / Bluesky posting
 * (`specs/future/bluesky-posting.md`).
 *
 * Pure and runtime-agnostic: imported by both server routes and client UI.
 */

/**
 * Narrow OAuth permission set asked for only when a creator opts in to posting
 * from Vox Pop. Checked in the spike (`bluesky-post-spike.mjs`): direct
 * `uploadBlob` to the PDS is automatically transcoded to HLS with captions by
 * Bluesky's AppView, so `rpc:com.atproto.repo.uploadBlob?aud=*` is not needed.
 */
export const ATMOSPHERE_POST_SCOPE =
    'repo:app.bsky.feed.post?action=create&action=delete blob:video/* blob:image/* blob:text/vtt';

/** Bluesky's post text limit in Unicode grapheme clusters. */
export const MAX_POST_GRAPHEMES = 300;

/** Max accepted mp4 upload size on the posting route (under Worker request limit). */
export const MAX_POST_VIDEO_BYTES = 25 * 1024 * 1024;

/** Allow only same-origin relative paths (never `//host`, absolute URLs, or control chars). */
export function isSafeReturnPath(path: string): boolean {
    if (!path.startsWith('/') || path.startsWith('//')) return false;
    if (/[\r\n\\]/.test(path)) return false;
    try {
        const parsed = new URL(path, 'https://voxpop.local');
        return parsed.origin === 'https://voxpop.local';
    } catch {
        return false;
    }
}

/** Append or replace a query parameter on a relative path while preserving existing params. */
export function appendQueryParam(path: string, key: string, value: string): string {
    const safe = isSafeReturnPath(path) ? path : '/';
    const url = new URL(safe, 'https://voxpop.local');
    url.searchParams.set(key, value);
    return `${url.pathname}${url.search}${url.hash}`;
}

/** Count Unicode grapheme clusters (matching Bluesky's 300-grapheme limit). */
export function graphemeLength(text: string): number {
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
        const seg = new Intl.Segmenter('en', { granularity: 'grapheme' });
        let count = 0;
        for (const _ of seg.segment(text)) count++;
        return count;
    }
    return [...text].length;
}

export interface RichTextLinkFacet {
    index: { byteStart: number; byteEnd: number };
    features: [{ $type: 'app.bsky.richtext.facet#link'; uri: string }];
}

/** Build a link facet indexed by UTF-8 bytes for the first occurrence of `url` in `text`. */
export function buildLinkFacet(text: string, url: string): RichTextLinkFacet | null {
    const start = text.indexOf(url);
    if (start < 0 || !url) return null;
    const enc = new TextEncoder();
    const byteStart = enc.encode(text.slice(0, start)).length;
    const byteEnd = byteStart + enc.encode(url).length;
    return {
        index: { byteStart, byteEnd },
        features: [{ $type: 'app.bsky.richtext.facet#link', uri: url }],
    };
}

/** Canonical `bsky.app` web URL for an `app.bsky.feed.post` AT-URI. */
export function bskyPostWebUrl(didOrHandle: string, atUri: string): string {
    const rkey = atUri.split('/').pop() ?? '';
    return `https://bsky.app/profile/${encodeURIComponent(didOrHandle)}/post/${encodeURIComponent(rkey)}`;
}

/** Parse `at://<repo>/<collection>/<rkey>`. Returns null if malformed. */
export function parseAtUri(
    uri: string,
): { repo: string; collection: string; rkey: string } | null {
    if (!uri.startsWith('at://')) return null;
    const parts = uri.slice('at://'.length).split('/');
    if (parts.length !== 3) return null;
    const [repo, collection, rkey] = parts;
    if (!repo || !collection || !rkey) return null;
    return { repo, collection, rkey };
}
