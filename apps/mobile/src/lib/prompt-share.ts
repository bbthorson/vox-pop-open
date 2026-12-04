import {
    promptEmbedCode as buildEmbedCode,
    promptPublicUrl as buildPublicUrl,
    promptShareMessage,
    type PromptShareTarget,
    type ShareOutcome,
} from '@vox-pop/shared/types/prompt-share';
import * as Clipboard from 'expo-clipboard';
import { Share } from 'react-native';
import { EMBED_BASE_URL, PUBLIC_BASE_URL } from '@/config/app';

/**
 * Prompt distribution — the device half.
 *
 * Every string here (the `/@handle/promptId` URL, the embed snippet, the share
 * sheet's subject and body) comes from `@vox-pop/shared/types/prompt-share`,
 * which apps/web's `lib/prompt-share.ts` reads too. A share link is a product
 * decision, and this app and the dashboard have to produce the same one for the
 * same prompt — see that module for the argument.
 *
 * What lives here is what is genuinely React Native's: the OS share sheet and
 * the clipboard. Web reaches those through `navigator.share` and
 * `navigator.clipboard`; neither exists in Hermes, which is why the split runs
 * exactly where it does.
 *
 * **The handle is the viewer's own.** Unlike web's `PromptView`, this app's
 * `PromptItem` carries no author — `GET /prompts` returns the signed-in user's
 * prompts, so the author is always the viewer and the handle comes off their
 * profile. Callers pass it in rather than this module reaching for a hook.
 */

export type { ShareOutcome };

/** Build the share target for one of the viewer's own prompts. */
export function promptShareTarget(
    prompt: { id: string; title: string },
    viewerHandle: string,
): PromptShareTarget {
    return { handle: viewerHandle, promptId: prompt.id, title: prompt.title };
}

/** Canonical public capture URL — apps/public, not the BFF and not apps/web. */
export function promptPublicUrl(target: PromptShareTarget): string {
    return buildPublicUrl(target, PUBLIC_BASE_URL);
}

/**
 * A creator's public page on apps/public. The settings hub header and the
 * Public profile screen both link here, so they share this one builder.
 */
export function profilePublicUrl(handle: string): string {
    return `${PUBLIC_BASE_URL}/@${encodeURIComponent(handle)}`;
}

/**
 * Copy-pasteable embed snippet, identical to the one the dashboard hands out.
 *
 * `EMBED_BASE_URL`, not `PUBLIC_BASE_URL` — see the note on that constant, and
 * on `promptEmbedCode` in the shared module. Both clients got this wrong
 * together, which is the failure mode a shared builder is supposed to prevent
 * and did not: the shared code took the wrong base, so agreeing with each other
 * only meant being identically broken.
 */
export function promptEmbedCode(target: PromptShareTarget): string {
    return buildEmbedCode(target, EMBED_BASE_URL);
}

/**
 * Hand the prompt link to the OS share sheet.
 *
 * **The URL goes in `message`, and `url` is left unset.** React Native's
 * Android `Share.share` ignores `url` outright — a payload that put the link
 * only there would open a share sheet carrying the title and nothing
 * actionable, on the one platform this app ships to. Composing the text and the
 * link into `message` is what actually travels.
 *
 * A cancelled sheet returns `'dismissed'`, not `'error'`: unlike web's
 * `navigator.share`, which rejects on cancel and cannot tell that apart from a
 * real failure, `Share.share` resolves with `dismissedAction`. So this reports
 * it honestly and the caller stays quiet, rather than copying to the clipboard
 * behind the back of someone who just backed out.
 *
 * A genuine throw — no share-capable target, activity failed to launch — does
 * fall back to the clipboard, because there the user asked for something and
 * would otherwise get nothing.
 */
export async function sharePromptLink(target: PromptShareTarget): Promise<ShareOutcome> {
    const { title, text, url } = promptShareMessage(target, PUBLIC_BASE_URL);

    try {
        const result = await Share.share(
            { title, message: `${text}\n${url}` },
            { dialogTitle: title },
        );
        return result.action === Share.sharedAction ? 'shared' : 'dismissed';
    } catch {
        return copyText(url);
    }
}

/** Clipboard write with the outcome reported rather than thrown, matching web. */
export async function copyText(text: string): Promise<ShareOutcome> {
    try {
        await Clipboard.setStringAsync(text);
        return 'copied';
    } catch {
        return 'error';
    }
}
