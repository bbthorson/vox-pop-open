/**
 * Prompt distribution — the URL and snippet builders behind every "share this
 * prompt" surface, on every client.
 *
 * A prompt's public URL is a **product decision, not a transport detail**: the
 * `/@handle/promptId` shape is the canonical capture link, it is what the embed
 * widget resolves, and it is what a creator pastes into a show notes field. The
 * BFF never hands it out — each client composes it — so, exactly like the reply
 * view filter next door in `./replies.ts` and the voicemail fallback rules in
 * `./voicemail.ts`, it has to be stated once or two clients will invent two
 * answers and only one of them will keep working.
 *
 * These started as `apps/web/src/lib/prompt-share.ts`. Growing the same share
 * affordance on `apps/mobile` was the moment to move rather than copy:
 * apps/mobile cannot import from apps/web (nor should it — that inverts the
 * dependency graph), while `@vox-pop/shared/types/*` is explicitly importable
 * under mobile's import firewall.
 *
 * **What stays with each client:** actually handing the link to the OS. Web has
 * `navigator.share` / `navigator.clipboard`; React Native has `Share` and
 * `expo-clipboard`. Those transports have nothing in common and no business
 * here. What is shared is every string they carry.
 *
 * **What this module deliberately does NOT take is a view type.** Web holds a
 * full `PromptView` with a hydrated author; mobile's prompt list is the
 * viewer's own prompts and carries no author at all (the handle comes from the
 * signed-in profile). Taking the two fields that actually matter lets both
 * describe the same link without either one's view shape leaking in here.
 */

/**
 * The base URL of the public capture surface (apps/public — the voxpop.audio
 * apex), scheme included and trailing slashes stripped.
 *
 * Passed in rather than read from the environment: the value comes from
 * `NEXT_PUBLIC_PUBLIC_BASE_URL` on web and `EXPO_PUBLIC_PUBLIC_BASE_URL` on
 * mobile, and `process.env.NEXT_PUBLIC_*` does not exist in Hermes. A module
 * that read either one would be importable from exactly one of the two clients,
 * which is the problem it exists to solve.
 */
export type PublicBaseUrl = string;

/**
 * The base URL of the **embed** surface (apps/embed — `embed.voxpop.audio`),
 * scheme included and trailing slashes stripped.
 *
 * Deliberately a distinct type from {@link PublicBaseUrl}, because passing one
 * where the other belongs is exactly the bug this alias exists to make
 * visible — see {@link promptEmbedCode} for why the two are not
 * interchangeable.
 */
export type EmbedBaseUrl = string;

/**
 * The two facts a share link is built from, plus the title the OS share sheet
 * shows as its subject.
 *
 * `promptId` is the post id (the AT Protocol rkey), NOT the `at://` URI —
 * mobile resolves one to the other in `prompt-wire.ts`, web reads
 * `record.id`. Passing a URI here produces a link that 404s, which is why the
 * field is named for what it wants.
 */
export interface PromptShareTarget {
    /** The prompt author's handle. A leading `@` is tolerated and stripped. */
    handle: string;
    /** The prompt's post id. */
    promptId: string;
    /** Prompt title, used as the share sheet's subject. Optional — audio-only
     *  prompts legitimately have none, and the fallback below covers it. */
    title?: string;
}

/**
 * The embed widget's script filename and custom-element tag.
 *
 * Mirrored by `APP_CONFIG.WIDGET_SCRIPT` / `WIDGET_TAG` in
 * `@vox-pop/bff-client/config/app`, which re-exports these rather than
 * redeclaring them — the snippet a creator pastes into a third-party page has
 * to name the element that `apps/embed` actually registers, and two literals
 * for one tag name is how that stops being true.
 */
export const WIDGET_SCRIPT = 'widget.js';
export const WIDGET_TAG = 'vox-pop-prompt';

/** The share sheet's body text, above the link. */
export const PROMPT_SHARE_TEXT = 'Listen and respond on Vox Pop';

/** Fallback subject when a prompt carries no title (an audio-only prompt). */
export const PROMPT_SHARE_FALLBACK_TITLE = 'Vox Pop';

/**
 * Strip a leading `@`. Handles are stored both ways depending on the source
 * (the AT Protocol handle, the profile document, a hand-typed value), and
 * apps/public strips the `@` when routing — so a doubled one is a 404.
 */
export function normalizeShareHandle(handle: string): string {
    return handle.replace(/^@/, '');
}

/**
 * Canonical public capture URL for a prompt.
 *
 * Public pages live on apps/public (the apex), NOT the inbox origin the
 * dashboard runs on and not the API origin the phone talks to — so this takes
 * the public base explicitly rather than deriving it from wherever the caller
 * happens to be running. `/@handle` matches the canonical public URL format.
 */
export function promptPublicUrl(target: PromptShareTarget, publicBaseUrl: PublicBaseUrl): string {
    return `${trimTrailingSlashes(publicBaseUrl)}/@${normalizeShareHandle(target.handle)}/${target.promptId}`;
}

/**
 * Canonical public profile URL for a handle, on the same public origin as
 * {@link promptPublicUrl}.
 */
export function publicProfileUrl(handle: string, publicBaseUrl: PublicBaseUrl): string {
    return `${trimTrailingSlashes(publicBaseUrl)}/@${normalizeShareHandle(handle)}`;
}

/**
 * Copy-pasteable embed snippet for a prompt.
 *
 * ## This takes the EMBED base, not the public base
 *
 * It used to take the public base, on the stated premise that "widget.js AND
 * the embedded prompt page are served by apps/public". Neither half was true,
 * and the snippet every creator copied was broken twice over:
 *
 *   1. **404.** `widget.js` lives in `apps/embed/public/` and is served from
 *      `embed.voxpop.audio`. apps/public has no such file, so the `<script>`
 *      tag resolved to nothing and the custom element never registered.
 *   2. **Refused to frame.** `widget.js` derives its iframe target from its own
 *      `document.currentScript.src` origin, so a script served from the apex
 *      would frame the apex — and apps/public sends
 *      `Content-Security-Policy: frame-ancestors 'none'` (middleware.ts and
 *      public/_headers both). Any third-party page framing it gets a blocked
 *      frame, by design: that surface carries the responder session cookie and
 *      the header is a clickjacking control, not an oversight.
 *
 * apps/embed exists precisely because it is the chrome-less, cookie-less
 * recorder that IS safe to frame from anywhere — which is why its README
 * forbids ever adding a frame header to it.
 *
 * The landing page's live demo had this right all along
 * (`DemoEmbed.astro` uses `APP_CONFIG.EMBED_BASE_URL`); only the snippet handed
 * to creators was wrong, which is why nobody noticed from the inside.
 *
 * Defense-in-depth: handles and ids are validated upstream to safe character
 * sets, but this snippet is pasted into arbitrary third-party HTML, so escape
 * the attribute values regardless.
 */
export function promptEmbedCode(target: PromptShareTarget, embedBaseUrl: EmbedBaseUrl): string {
    const base = trimTrailingSlashes(embedBaseUrl);
    return (
        `<script src="${base}/${WIDGET_SCRIPT}" defer></script>\n` +
        `<${WIDGET_TAG} handle="${escapeAttr(normalizeShareHandle(target.handle))}" ` +
        `prompt-id="${escapeAttr(target.promptId)}"></${WIDGET_TAG}>`
    );
}

/**
 * The payload an OS share sheet is handed — subject, body, link.
 *
 * Shaped to match the Web Share API's `ShareData` because that is the stricter
 * of the two consumers; React Native's `Share.share` takes `{ title, message }`
 * and each client maps this onto it. Sharing what the *user sees* (rather than
 * only the URL builder) is the point: the same prompt shared from a phone and
 * from a laptop should arrive in the recipient's chat reading the same way.
 */
export interface PromptShareMessage {
    title: string;
    text: string;
    url: string;
}

export function promptShareMessage(
    target: PromptShareTarget,
    publicBaseUrl: PublicBaseUrl,
): PromptShareMessage {
    return {
        title: target.title?.trim() || PROMPT_SHARE_FALLBACK_TITLE,
        text: PROMPT_SHARE_TEXT,
        url: promptPublicUrl(target, publicBaseUrl),
    };
}

/**
 * The outcome of a share attempt, reported rather than thrown.
 *
 * Callers need the distinction because a silent clipboard write reads as an
 * inert button (finding M4 in the apps/public audit) — so the confirmation
 * rendered has to match the path actually taken.
 *
 *   - `shared`    — the OS share sheet took it. Self-evident; needs no toast.
 *   - `copied`    — the clipboard fallback ran. Needs an inline confirmation.
 *   - `dismissed` — the user closed the share sheet. Not a failure, and not
 *                   something to announce.
 *   - `error`     — nothing happened and the user should be told.
 *
 * `dismissed` is producible only on React Native: `Share.share` resolves with
 * `dismissedAction`, whereas `navigator.share` *rejects* on cancel and cannot
 * be told apart from a genuine failure — which is why web falls through to the
 * clipboard there rather than reporting it. The member exists here anyway so
 * the platform that can tell the difference isn't forced to call a cancel an
 * error.
 */
export type ShareOutcome = 'shared' | 'copied' | 'dismissed' | 'error';

/** Escape a value for interpolation into an HTML attribute. */
function escapeAttr(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

/**
 * Both clients already strip trailing slashes when they build their base URL,
 * so this is belt-and-braces — but a `//@handle` path is served by neither
 * apps/public route table, and the failure is a 404 nobody attributes to a
 * stray slash in an env var.
 */
function trimTrailingSlashes(base: string): string {
    return base.replace(/\/+$/, '');
}
