/**
 * safeHref — render-time defence against non-http(s) URLs in `<a href>`.
 *
 * The write-path schema (`UserRecordSchema.website`, `links[].url`,
 * `OrganizationRecordSchema.websiteUrl`) now rejects non-http(s) schemes, but
 * rows persisted before that fix may still carry `javascript:` or other
 * dangerous schemes. This helper sanitises at render so existing data can
 * never become an XSS vector.
 *
 * Returns `undefined` for any URL whose scheme is not http or https. React
 * will omit the `href` attribute entirely when the value is `undefined`,
 * producing a safe (non-navigable) anchor element rather than an alert-firing
 * one.
 *
 * Audit ref: M7 — Stored XSS via `javascript:` URLs in public profile links.
 */
export function safeHref(url: string | null | undefined): string | undefined {
    if (!url) return undefined;
    // Trim first so a legacy row stored with surrounding whitespace (e.g.
    // " https://example.com") still renders; a trimmed `javascript:` is still
    // rejected, so the security guarantee is unchanged.
    const trimmed = url.trim();
    return /^https?:\/\//i.test(trimmed) ? trimmed : undefined;
}
