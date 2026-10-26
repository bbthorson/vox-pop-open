import type { PromptView } from 'shared/types/views';
import {
    promptEmbedCode as buildEmbedCode,
    promptPublicUrl as buildPublicUrl,
    promptShareMessage,
    publicProfileUrl as buildProfileUrl,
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
 * ## There is no fallback to `author.id`, deliberately
 *
 * There used to be — `author.handle || author.id` — on the stated premise that
 * "a link built off the id at least resolves for the owner". That premise was
 * never true: `GET /api/v1/resolve/:handle` matches a handle or an org slug and
 * has no uid branch, so `/@<uid>/<postId>` 404s for everyone including its
 * author, and the OG card and oEmbed lookups miss with it.
 *
 * It was also not the rare mid-onboarding case the comment described. The BFF
 * did not hydrate prompt authors at all, so `author.handle` was undefined on
 * *every* prompt and the fallback fired on *every* share — which is why no
 * shared prompt link has ever unfurled. The BFF hydrates it now
 * (`lib/prompt-author.ts`); what is left here is the genuinely handle-less
 * account, and for that a dead link is worse than no link. Callers check
 * {@link canSharePrompt} and offer the fix instead.
 */
function shareTarget(prompt: PromptView): PromptShareTarget {
    return {
        handle: prompt.author?.handle ?? '',
        promptId: prompt.record.id,
        title: prompt.record.title,
    };
}

/**
 * Whether this prompt can produce a working public link.
 *
 * False only when the author carries no handle — an account that has not
 * finished onboarding, or one whose profile row is gone. Every share surface
 * gates on this rather than rendering a URL that resolves to nothing.
 */
export function canSharePrompt(prompt: PromptView): boolean {
    return Boolean(prompt.author?.handle);
}

/** Someone's public profile page (apps/public). */
export function profilePublicUrl(handle: string): string {
    return buildProfileUrl(handle, APP_CONFIG.PUBLIC_BASE_URL);
}

/**
 * Someone else's prompt on apps/public, linked from the Relationships drill-in.
 * Built from the handle the caller already holds rather than `prompt.author`,
 * since the drill-in has already checked the prompt is that person's.
 */
export function theirPromptPublicUrl(handle: string, promptId: string): string {
    return buildPublicUrl({ handle, promptId, title: '' }, APP_CONFIG.PUBLIC_BASE_URL);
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
