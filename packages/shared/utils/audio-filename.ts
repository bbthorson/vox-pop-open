/**
 * Download filenames for audio renditions.
 *
 * A reply's stored object is content-addressed — the URL ends in a CID — so a
 * plain `<a download>` hands the creator `bafkreigh2ak...` with no extension.
 * That is useless in an edit session, where the whole point is to find the clip
 * again in a bin of twenty. These helpers build the name the download carries
 * instead: `show-prompt-replier.mp3`.
 *
 * Shared rather than app-local because two deployables need the same answer:
 * the BFF composes the name from post + identity data it already holds, and
 * `functions/` re-derives a safe form of whatever name it is handed before
 * putting it in a `Content-Disposition` header.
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
    /** Whoever left the reply — handle, display name, or phone number. */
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
