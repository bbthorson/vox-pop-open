import { type Context } from 'hono';
import { callAntiphonyJson } from './antiphony-client.js';
import type { AntiphonyPostView } from './antiphony-post-view.js';

/**
 * "Does this viewer own this prompt?" — the guard in front of every write that
 * names a prompt by id (Stream 4 F7 C + H).
 *
 * Antiphony is the only authority on authorship: the BFF stores no `authorId`
 * of its own for a post, so the check has to be a read against the platform
 * with the viewer as the acting actor, and `viewer.isAuthor` is the answer.
 *
 * Both halves of the check matter, and each has a distinct failure mode:
 *
 *   - **not the author** — an owner could otherwise name a *stranger's* prompt
 *     and act on it: route their callers' voicemail into someone else's inbox
 *     (`voicemail-config.ts`) or archive a prompt they don't own (`prompts.ts`).
 *   - **not a prompt** — replies are posts too, and share the id space. Acting
 *     on one produces nonsense downstream (an extension addressing a reply
 *     yields a reply-to-a-reply from a stranger, which Antiphony's participant
 *     gating rejects at record time — after the caller has spoken their whole
 *     message).
 *
 * A post the viewer cannot see comes back 404 from Antiphony, which is also
 * what this returns: "not found" and "not yours to see" are deliberately the
 * same answer, so the route can't be used to probe for a prompt's existence.
 *
 * Callers get a reason code, not a message — the phrasing belongs to the route
 * (what the caller was *trying* to do differs), the classification doesn't.
 */

export type PromptOwnership =
    | { ok: true; post: AntiphonyPostView }
    | { ok: false; status: 404; reason: 'not_found' }
    | { ok: false; status: 403; reason: 'not_author' }
    | { ok: false; status: 400; reason: 'not_a_prompt' };

export async function checkPromptOwnership(
    c: Context,
    promptId: string,
    uid: string,
): Promise<PromptOwnership> {
    const res = await callAntiphonyJson<AntiphonyPostView>(
        c,
        'GET',
        `/api/v1/posts/${encodeURIComponent(promptId)}`,
        { actingActor: uid },
    );
    if (!res.ok || !res.data) {
        return { ok: false, status: 404, reason: 'not_found' };
    }
    if (res.data.viewer?.isAuthor !== true) {
        return { ok: false, status: 403, reason: 'not_author' };
    }
    if (res.data.kind !== 'prompt') {
        return { ok: false, status: 400, reason: 'not_a_prompt' };
    }
    return { ok: true, post: res.data };
}
