/**
 * Normalize a handle out of a URL segment: percent-decode, drop a leading `@`,
 * lowercase.
 *
 * Same three steps the `[handle]` pages do inline, including the try/catch —
 * `decodeURIComponent` throws on a malformed escape (`/@%`), which a crawler or
 * a scanner will absolutely send, and an OG endpoint that 500s is worse than
 * one that serves a generic card.
 */
export function normalizeHandle(raw: string | undefined): string {
    if (!raw) return '';
    try {
        return decodeURIComponent(raw).toLowerCase().replace(/^@/, '');
    } catch {
        return raw.toLowerCase().replace(/^@/, '');
    }
}
