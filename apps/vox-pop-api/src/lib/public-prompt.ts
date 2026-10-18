import type { PromptAppState } from './ports/prompt-app-state.js';

/**
 * Whether a prompt is gone for everyone but its author: archived by the owner,
 * or hidden by an operator's takedown.
 *
 * One rule, read by every anonymous entry point to a prompt, so they cannot
 * disagree about which prompts exist:
 *
 *   - `GET /prompts/{postId}` (the public read the capture page, OG card and
 *     embed render) answers such a prompt with a 404 for anyone but its author;
 *   - `POST /audio/upload-pending` (the embed's anonymous upload) refuses to
 *     stage a reply against it, with the same 404.
 *
 * Archiving is documented as "closed to new replies" (`PromptStatus`), and the
 * public read's 404 is how that is enforced for the capture page. Before this
 * helper the upload checked only that the post existed, so an embed could
 * still stage audio against a prompt nobody could see.
 */
export function isPromptGoneToPublic(state: Pick<PromptAppState, 'status' | 'moderationHidden'>): boolean {
    return state.status === 'archived' || state.moderationHidden === true;
}
