import type { Context } from 'hono';
import { getAntiphonyPost } from './antiphony-client.js';
import { postIdFromUri, type AntiphonyPostView } from './antiphony-post-view.js';
import { getOrgPromptOwnership } from './ports/bindings.js';
import { organizationService } from './ports/bindings-identity.js';

/**
 * Who may hear a prompt's replies, and who may manage an org prompt
 * (`specs/organizations.md` § 3 and § 8, decided 2026-12-15).
 *
 * Reply spaces are `managing-app`: Antiphony answers the BFF's tenant read for
 * any reply, and never asks Vox Pop who the viewer is. So this module IS the
 * rule, applied before a signed playback URL or a transcript leaves the BFF.
 *
 *   - **The prompt's author** hears every reply, with the owner tier (their
 *     notes, read state, AI scores, a handle-less replier's contact details).
 *   - **A member of the prompt's org** hears every reply too (an org prompt is
 *     a Slack public channel), with the non-owner view: the reply, not the
 *     prompter's workspace.
 *   - Anyone else hears only the replies they recorded themselves, which is
 *     the caller's filter, not this module's.
 *
 * Membership is re-read on every call, so a removed member's next request is
 * refused (§ 8: removal is effective at once, not at the next token refresh).
 */

export type ReplyAccess =
    | { level: 'author' }
    | { level: 'org-member'; orgId: string; role: 'owner' | 'admin' | 'member' }
    | { level: 'none' };

/**
 * The viewer's access to the replies under `root`, a prompt read with the
 * viewer as the acting actor (so `viewer.isAuthor` is about them). The author
 * check costs nothing; anyone else costs two point reads, the org index and
 * the membership row.
 */
export async function resolveReplyAccess(root: AntiphonyPostView, viewerUid: string): Promise<ReplyAccess> {
    if (root.viewer?.isAuthor === true) return { level: 'author' };
    // Only a prompt has an org. A reply named as a root is malformed, and must
    // not be let in through an index row that happens to share its id.
    if (root.kind !== 'prompt') return { level: 'none' };
    return orgMemberAccess(postIdFromUri(root.uri), viewerUid);
}

/** The org half of {@link resolveReplyAccess}, for a caller holding only the prompt's id. */
export async function orgMemberAccess(promptId: string, viewerUid: string): Promise<ReplyAccess> {
    const org = await getOrgPromptOwnership(promptId);
    if (!org) return { level: 'none' };
    const role = await organizationService.getMemberRole(org.orgId, viewerUid);
    return role ? { level: 'org-member', orgId: org.orgId, role } : { level: 'none' };
}

/** Can this access hear the replies? */
export function canHearReplies(access: ReplyAccess): boolean {
    return access.level !== 'none';
}

// ---------------------------------------------------------------------------
// Managing a prompt: archive, re-activate, list, unlist
// ---------------------------------------------------------------------------

/**
 * `checkPromptOwnership` widened to the org's admins: "the org owns it"
 * (§ 3, "Who controls an org prompt"). The app-layer writes this guards
 * (`prompt_app_state` status and visibility) never touch the Antiphony post,
 * so an admin who didn't record the prompt can make them.
 *
 * Same reason codes and statuses as `checkPromptOwnership`, plus what the
 * caller needs to apply org rules: the prompt's org, and whether the viewer
 * recorded it.
 */
export type PromptManagement =
    | { ok: true; post: AntiphonyPostView; isAuthor: boolean; org: { orgId: string; role: 'owner' | 'admin' | 'member' } | null }
    | { ok: false; status: 404; reason: 'not_found' }
    | { ok: false; status: 403; reason: 'not_author' }
    | { ok: false; status: 400; reason: 'not_a_prompt' };

export async function checkPromptManagement(c: Context, promptId: string, uid: string): Promise<PromptManagement> {
    const res = await getAntiphonyPost(c, promptId, { actingActor: uid });
    if (!res.ok || !res.data) return { ok: false, status: 404, reason: 'not_found' };
    const post = res.data;
    const isAuthor = post.viewer?.isAuthor === true;

    // The org check runs for the author too: the route needs to know an
    // author's prompt is an org's (unlisting is the org's call).
    const ownership = post.kind === 'prompt' ? await getOrgPromptOwnership(promptId) : null;
    const role = ownership ? await organizationService.getMemberRole(ownership.orgId, uid) : null;
    const org = ownership && role ? { orgId: ownership.orgId, role } : null;

    const isOrgAdmin = org !== null && (org.role === 'owner' || org.role === 'admin');
    if (!isAuthor && !isOrgAdmin) return { ok: false, status: 403, reason: 'not_author' };
    if (post.kind !== 'prompt') return { ok: false, status: 400, reason: 'not_a_prompt' };
    return { ok: true, post, isAuthor, org };
}
