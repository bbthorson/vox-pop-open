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
    return false;
}

/** The handle as it belongs in a URL: the stored one, else what was asked for. */
export function canonicalHandle(resolution: HandleResolution, requested: string): string {
    return resolution.type === 'user'
        ? (resolution.profile.handle || requested)
        : resolution.org.record.slug;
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
 * Cheap syntactic filter for a normalized `[handle]` segment (user handle or
 * org slug) BEFORE calling the BFF.
 *
 * User handles are `[a-z0-9_]{3,20}` and org slugs are `[a-z0-9-]{3,30}`, so
 * anything outside `[a-z0-9_-]{3,30}` — notably vulnerability-scanner probes
 * like `.env`, `wp-login.php`, `config.json`, or malformed escapes — cannot
 * possibly resolve and should 404 immediately without spending a BFF call.
 */
const PLAUSIBLE_HANDLE_RE = /^[a-z0-9_-]{3,30}$/;

export function isPlausibleHandle(normalizedHandle: string): boolean {
    return PLAUSIBLE_HANDLE_RE.test(normalizedHandle);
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
