/**
 * Download filenames for audio renditions.
 *
 * A reply's stored object is content-addressed — the URL ends in a CID — so a
 * plain `<a download>` hands the creator `bafkreigh2ak...` with no extension.
 * That is useless in an edit session, where the whole point is to find the clip
 * again in a bin of twenty. These helpers build the name the download carries
 * instead: `show-prompt-replier.mp3`.
 *
 * The BFF composes the name from post + identity data it already holds
 * ({@link buildAudioDownloadFilename}), then emits it as an attachment header
 * ({@link buildContentDisposition}) on the route that streams the bytes.
 *
 * `apps/audio-rendition` carried its own copy of the disposition builder rather
 * than importing this one — a standalone deployable with no `@vox-pop/shared`
 * dependency. That duplication is **gone**: the service was retired (step 4f)
 * and deleted from this repo, so this is the only copy. Same reasoning as
 * telephony mirroring `buildRenditionUrl`.
 *
 * Everything here emits **ASCII only**. That is deliberate: the output crosses
 * an HTTP header, and an allowlist that cannot produce a quote, a backslash, a
 * path separator, or a CR/LF is a structurally stronger guarantee than escaping
 * a denylist would be. Non-Latin titles degrade to their transliterable parts
 * (or to the fallback), which is the right trade for a filename.
 */

/** Per-part cap. Three parts plus separators stays well inside filesystem limits. */
const MAX_PART_LENGTH = 48;

/** Used when every part slugifies away (e.g. a CJK-only title with no ASCII). */
const FALLBACK_STEM = 'audio';

/**
 * Reduce one human-authored string to a filename-safe ASCII slug.
 *
 * `NFKD` + combining-mark strip is what turns `Café` into `cafe` rather than
 * `caf`; without it, accented Latin — common in real show titles — loses
 * characters instead of folding them.
 *
 * Returns `''` when nothing survives, so callers can drop the part entirely
 * rather than emit a lone separator.
 */
export function slugifyFilenamePart(raw: string | null | undefined, maxLength = MAX_PART_LENGTH): string {
    if (!raw) return '';
    return raw
        .normalize('NFKD')
        // Strip combining marks left behind by the decomposition.
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        // Allowlist, not denylist: anything that isn't an ASCII alphanumeric
        // becomes a separator, which is what makes header injection impossible
        // by construction rather than by exhaustive escaping.
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, maxLength)
        // The slice can land mid-separator; don't leave a trailing dash.
        .replace(/-+$/g, '');
}

/**
 * Compose the download filename for a single audio post.
 *
 * Parts are slugified, empties are dropped, and the rest join with `-`. The
 * ordering is deliberate — show first, then prompt, then replier — so a
 * directory of exports sorts into show → prompt groups on name alone.
 *
 * Collisions are possible (the same person replying twice to one prompt) and
 * deliberately unhandled here: browsers disambiguate downloads themselves, and
 * a bulk export that needs uniqueness should add its own discriminator rather
 * than push an id into every single-file download's name.
 */
export function buildAudioDownloadFilename(parts: {
    /** The prompt owner — their handle or display name. */
    show?: string | null;
    /** The prompt's title. */
    prompt?: string | null;
    /** Whoever left the reply — handle, display name, or a masked phone label. Never a full number. */
    replier?: string | null;
    /** Container extension, without the dot. Defaults to `mp3`. */
    extension?: string;
}): string {
    const extension = slugifyFilenamePart(parts.extension ?? 'mp3', 8) || 'mp3';
    const stem = [parts.show, parts.prompt, parts.replier]
        .map((p) => slugifyFilenamePart(p))
        .filter((p) => p.length > 0)
        .join('-');

    return `${stem || FALLBACK_STEM}.${extension}`;
}

/** Cap on the whole header value's filename, extension included. */
const MAX_DISPOSITION_LENGTH = 120;

/**
 * Build a `Content-Disposition: attachment` header for a download name.
 *
 * **This is a header-injection boundary**, and it is written as one even though
 * its only caller hands it a value that already passed through
 * {@link slugifyFilenamePart} (so `[a-z0-9.-]` only) and arrived inside a signed
 * token. Two reasons not to lean on that: the sanitizer and this function can
 * drift independently, and "the value is ours" is exactly the assumption that
 * stops being true the first time someone adds a second caller.
 *
 * Two independent defences:
 *
 *  - The `filename=` token is reduced to an **allowlist** of `[A-Za-z0-9._-]`.
 *    A CR, an LF, a `"`, or a `\` cannot survive that, so the quoted string
 *    cannot be broken out of and a second header cannot be spliced in.
 *  - The `filename*=` token is RFC 5987 percent-encoded. `encodeURIComponent`
 *    leaves `'()*` alone and those are **not** `attr-char` — `'` in particular
 *    is the parameter's own delimiter — so they get escaped explicitly.
 *
 * Both are emitted: `filename*` gives non-Latin names a faithful rendering in
 * every current browser, and `filename` is the fallback for anything that does
 * not implement RFC 5987.
 *
 * Ported from `apps/audio-rendition/src/rendition.ts`, which set this header
 * from a query parameter until the BFF took ownership of it (migration step 4e).
 * Antiphony's audio route, which now serves the rendition, deliberately sets no
 * `Content-Disposition` — it writes to R2 and serves no browser.
 */
export function buildContentDisposition(requested: string, extension = 'mp3'): string {
    const trimmed = requested
        // Control characters first — everything downstream assumes they're gone.
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f]/g, '')
        // Path separators would let a name imply a directory to some clients.
        .replace(/[\\/]/g, '-')
        .trim()
        .slice(0, MAX_DISPOSITION_LENGTH);

    const named = trimmed.length > 0 ? trimmed : FALLBACK_STEM;
    const suffix = `.${extension}`;
    const withExtension = named.toLowerCase().endsWith(suffix.toLowerCase()) ? named : `${named}${suffix}`;

    const asciiFallback = withExtension.replace(/[^A-Za-z0-9._-]/g, '_');
    const encoded = encodeURIComponent(withExtension).replace(
        /['()*]/g,
        (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
    );

    return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}
