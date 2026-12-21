import type { HandleResolution, PromptView } from 'shared/types/views';

/**
 * URL and ownership rules shared by every route that turns `/{handle}/{id}`
 * into a prompt: the prompt page, its OG card and the oEmbed endpoint. They
 * used to carry their own copies, and oEmbed's had no ownership check at all —
 * `/@anyone/{someone-else's-prompt}` 404'd as a page but unfurled as a card
 * crediting the wrong person.
 */

/**
 * Does the handle in the URL own this prompt? A prompt id is global, so
 * without this any prompt renders under any handle.
 *
 * Org handles never own a prompt yet, and that is not a placeholder bug: no
 * post carries an org facet (nothing writes one, and Antiphony has no field
 * for it), so there is nothing to compare against. The org → prompt index in
 * `specs/organizations.md` is what makes this branch real. Comparing against
 * the adapter's `orgId: null` used to give the same answer by accident.
 */
export function promptBelongsTo(resolution: HandleResolution, prompt: PromptView): boolean {
    if (resolution.type === 'user') return prompt.record.authorId === resolution.profile.id;
    return prompt.organization?.id === resolution.org.record.id;
}

/** The handle as it belongs in a URL: the stored one, else what was asked for. */
export function canonicalHandle(resolution: HandleResolution, requested: string): string {
    return resolution.type === 'user'
        ? (resolution.profile.handle || requested)
        : (resolution.org.groupHandle || resolution.org.record.slug);
}

/**
 * Decode a raw `[handle]` route segment. `decodeURIComponent` throws on a
 * malformed escape (a trailing `%`); the raw segment is the best answer then.
 */
export function decodeSegment(raw: string): string {
    try {
        return decodeURIComponent(raw);
    } catch {
        return raw;
    }
}

/** Normalize a raw `[handle]` segment into a lookup key: no `@`, lower case. */
export function handleKey(raw: string): string {
    return decodeSegment(raw).toLowerCase().replace(/^@/, '');
}

/**
 * Is the requested segment exactly the canonical one (`@handle`)?
 *
 * Every public page answers at `/handle`, `/@Handle` and `/@handle` alike, and
 * each of those used to declare itself canonical — three indexable URLs for
 * one page. The caller 308s anything this rejects to the `@`-form, which is
 * what the sitemap, share links and oEmbed `author_url` all publish.
 */
export function isCanonicalSegment(raw: string, handle: string): boolean {
    return decodeSegment(raw) === `@${handle}`;
}

/**
 * Cheap syntactic filter for a normalized `[handle]` segment BEFORE calling
 * the BFF.
 *
 * Three shapes can resolve:
 *
 * - a Vox Pop handle (`[a-z0-9_]{3,20}`) or org slug (`[a-z0-9-]{3,30}`) — the
 *   old URLs, kept as aliases;
 * - an atproto handle (`alice.bsky.social`), the canonical form since
 *   2026-12-20 (specs/future/replier-atproto-identity.md § 7);
 * - a DID (`did:plc:…`, `did:web:…`), the link that survives a handle change.
 *
 * The point is to 404 scanner probes without spending a BFF call. Before
 * atproto handles, nothing with a dot could resolve, so `.env` and
 * `wp-login.php` failed the character class. Now a dot is legal, so the probes
 * are caught by their last label instead: no top-level domain is named `php`,
 * `json` or `env`, and an atproto handle has to end in one.
 */
const PLAUSIBLE_LEGACY_RE = /^[a-z0-9_-]{3,30}$/;
const ATPROTO_HANDLE_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
// Loose on `did:plc` on purpose: real ones are 24 base32 characters, but the
// dev fixtures' synthetic DIDs are not, and this only filters probes.
const DID_RE = /^did:(plc:[a-z0-9]{8,64}|web:[a-z0-9.-]{1,253}(%3a[0-9]{1,5})?)$/;

/**
 * Last labels that are file extensions a scanner asks for, not top-level
 * domains. `.zip` and `.mov` are real TLDs but no one's handle, and the cost of
 * a wrong guess is a 404 for an account that can still use its DID link.
 */
const PROBE_TLDS = new Set([
    'php', 'json', 'xml', 'txt', 'js', 'mjs', 'css', 'map', 'html', 'htm', 'asp', 'aspx', 'jsp',
    'cgi', 'env', 'bak', 'old', 'orig', 'sql', 'db', 'sqlite', 'yml', 'yaml', 'ini', 'cfg', 'conf',
    'config', 'log', 'git', 'svn', 'zip', 'gz', 'tgz', 'tar', 'rar', 'png', 'jpg', 'jpeg', 'gif',
    'ico', 'svg', 'webp', 'mov', 'mp4', 'pem', 'key', 'crt', 'swp', 'sh', 'py', 'rb', 'pl', 'action',
    'do', 'local', 'localhost', 'internal', 'invalid', 'arpa', 'onion',
]);

export function isPlausibleHandle(normalizedHandle: string): boolean {
    if (PLAUSIBLE_LEGACY_RE.test(normalizedHandle)) return true;
    if (normalizedHandle.startsWith('did:')) return DID_RE.test(normalizedHandle);
    if (normalizedHandle.length > 253 || !ATPROTO_HANDLE_RE.test(normalizedHandle)) return false;
    const tld = normalizedHandle.slice(normalizedHandle.lastIndexOf('.') + 1);
    return !PROBE_TLDS.has(tld);
}

/**
 * Cheap syntactic filter for a `[promptId]` segment BEFORE calling the BFF.
 *
 * Prompt IDs are Antiphony TIDs or legacy alphanumeric/UUID ids (`[a-zA-Z0-9_-]`)
 * — never dotfiles (`.env`), file extensions (`install.php`), or path escapes.
 */
const PLAUSIBLE_PROMPT_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export function isPlausiblePromptId(promptId: string): boolean {
    return PLAUSIBLE_PROMPT_ID_RE.test(promptId);
}
