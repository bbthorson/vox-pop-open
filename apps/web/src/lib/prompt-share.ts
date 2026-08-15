import type { PromptView } from 'shared/types/views';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

/**
 * Prompt distribution helpers — the URL/snippet builders behind every share
 * surface in the dashboard.
 *
 * Lifted out of `PromptActionMenu` so the share dialog, the post-publish
 * callout in the prompt detail panel, and any future distribute surface all
 * derive the same strings from one place (tech-debt #4b, archived to
 * `docs/archive/tech-debt-resolved-2026H1.md`: "build it once as a shared
 * component").
 */

/** Strip a leading `@` — handles are stored both ways depending on the source. */
function cleanHandle(prompt: PromptView): string {
    const handle = prompt.author?.handle || prompt.author?.id || '';
    return handle.replace(/^@/, '');
}

/**
 * Canonical public capture URL for a prompt.
 *
 * Public pages live on apps/public (the `prompts.` host), NOT the inbox origin
 * this dashboard runs on — so this uses the configured public base rather than
 * `window.location.origin`. `/@handle` matches the canonical public URL format
 * (apps/public strips the `@` when routing).
 */
export function promptPublicUrl(prompt: PromptView): string {
    return `${APP_CONFIG.PUBLIC_BASE_URL}/@${cleanHandle(prompt)}/${prompt.record.id}`;
}

/**
 * Copy-pasteable embed snippet for a prompt.
 *
 * `widget.js` AND the embedded prompt page are served by apps/public — the
 * widget derives its iframe target from its own `<script src>` origin, so
 * pointing the script at `PUBLIC_BASE_URL` makes the iframe load from there too.
 *
 * Defense-in-depth: handles and IDs are validated upstream to safe character
 * sets, but this snippet is pasted into arbitrary third-party HTML, so escape
 * the attribute values regardless.
 */
export function promptEmbedCode(prompt: PromptView): string {
    return (
        `<script src="${APP_CONFIG.PUBLIC_BASE_URL}/${APP_CONFIG.WIDGET_SCRIPT}" defer></script>\n` +
        `<${APP_CONFIG.WIDGET_TAG} handle="${escapeAttr(cleanHandle(prompt))}" ` +
        `prompt-id="${escapeAttr(prompt.record.id)}"></${APP_CONFIG.WIDGET_TAG}>`
    );
}

export type ShareOutcome = 'shared' | 'copied' | 'error';

/**
 * Hand the prompt link to the OS share sheet, falling back to the clipboard.
 *
 * Mirrors the flow `apps/public`'s `PublicPrompt` uses so the creator and the
 * listener get the same behavior on the same device. Returns which path was
 * taken so the caller can render the right confirmation — a silent clipboard
 * write reads as an inert button (finding M4 in the apps/public audit).
 */
export async function sharePromptLink(prompt: PromptView): Promise<ShareOutcome> {
    const url = promptPublicUrl(prompt);

    if (typeof navigator === 'undefined') return 'error';

    const shareData = {
        title: prompt.record.title || 'Vox Pop',
        text: 'Listen and respond on Vox Pop',
        url,
    };

    // Older Safari supports navigator.share without navigator.canShare — only
    // gate on canShare when it exists.
    const canUseShare =
        !!navigator.share && (!navigator.canShare || navigator.canShare(shareData));

    if (canUseShare) {
        try {
            await navigator.share(shareData);
            return 'shared';
        } catch {
            /* user cancelled or the sheet failed — fall through to clipboard */
        }
    }

    return copyText(url);
}

/** Clipboard write with the outcome reported rather than thrown. */
export async function copyText(text: string): Promise<ShareOutcome> {
    try {
        if (typeof navigator === 'undefined' || !navigator.clipboard) {
            throw new Error('no clipboard');
        }
        await navigator.clipboard.writeText(text);
        return 'copied';
    } catch {
        // Clipboard unavailable or denied (insecure context, permission policy).
        return 'error';
    }
}

function escapeAttr(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}
