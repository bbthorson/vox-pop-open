import type { PromptView } from 'shared/types/views';
import {
    promptEmbedCode as buildEmbedCode,
    promptPublicUrl as buildPublicUrl,
    promptShareMessage,
    type PromptShareTarget,
    type ShareOutcome,
} from 'shared/types/prompt-share';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

/**
 * Prompt distribution — the browser half.
 *
 * The strings themselves (the `/@handle/promptId` URL, the embed snippet, the
 * share sheet's subject and body) moved to `shared/types/prompt-share` when
 * apps/mobile grew the same share affordance: apps/mobile cannot import from
 * apps/web, and two copies of a link format is two answers — the same reasoning
 * that moved `REPLY_VIEW_OPTIONS` out of `config/dashboard-controls.ts` and
 * `personLabel` out of `lib/person-label.ts`.
 *
 * What is left here is what is genuinely the browser's: `navigator.share`,
 * `navigator.clipboard`, and the `PromptView` → target projection. Every
 * existing `@/lib/prompt-share` import site keeps working.
 */

export type { ShareOutcome };

/**
 * Project a hydrated `PromptView` onto the two fields a share link needs.
 *
 * `author.handle` falls back to `author.id`, matching the pre-move behaviour —
 * a profile mid-onboarding can have an id and no handle yet, and a link built
 * off the id at least resolves for the owner.
 */
function shareTarget(prompt: PromptView): PromptShareTarget {
    return {
        handle: prompt.author?.handle || prompt.author?.id || '',
        promptId: prompt.record.id,
        title: prompt.record.title,
    };
}

/** Canonical public capture URL for a prompt (apps/public, not this origin). */
export function promptPublicUrl(prompt: PromptView): string {
    return buildPublicUrl(shareTarget(prompt), APP_CONFIG.PUBLIC_BASE_URL);
}

/**
 * Copy-pasteable embed snippet for a prompt.
 *
 * `EMBED_BASE_URL`, not `PUBLIC_BASE_URL` — apps/public serves no `widget.js`
 * and is `frame-ancestors 'none'`, so the public base produced a snippet that
 * 404'd and then refused to frame. See `shared/types/prompt-share`.
 */
export function promptEmbedCode(prompt: PromptView): string {
    return buildEmbedCode(shareTarget(prompt), APP_CONFIG.EMBED_BASE_URL);
}

/**
 * Hand the prompt link to the OS share sheet, falling back to the clipboard.
 *
 * Mirrors the flow `apps/public`'s `PublicPrompt` uses so the creator and the
 * listener get the same behavior on the same device, and — since the payload
 * comes from the shared builder — the same behaviour the phone app gets.
 * Returns which path was taken so the caller can render the right confirmation:
 * a silent clipboard write reads as an inert button (finding M4 in the
 * apps/public audit).
 */
export async function sharePromptLink(prompt: PromptView): Promise<ShareOutcome> {
    const shareData = promptShareMessage(shareTarget(prompt), APP_CONFIG.PUBLIC_BASE_URL);

    if (typeof navigator === 'undefined') return 'error';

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

    return copyText(shareData.url);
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
