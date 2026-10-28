import type { Context } from 'hono';
import { callAntiphonyJson } from './antiphony-client.js';
import { postIdFromUri, type AntiphonyPostView } from './antiphony-post-view.js';
import { deactivateUser, deleteAllPushDevices, setPromptStatuses } from './ports/bindings.js';
import { logger } from './logger.js';

/**
 * Deactivate an account so that nothing stays live
 * (`specs/drafts/partner-readiness.md` § 0.4, decided 2026-10-20).
 *
 * Deactivation is not erasure: nothing here deletes a recording, and an
 * operator can restore the account. What it guarantees is that a deactivated
 * account has no live connections:
 *
 *   - **Every prompt is archived.** An archived prompt is a 404 to the public
 *     read, the embed and `upload-pending`, and the owner can unarchive it if
 *     the account is ever restored.
 *   - **Push stops:** every push token is dropped.
 *   - **Phone calls stop routing:** the forwarded and dedicated-number lookups
 *     skip a deactivated owner (`call-forwarding-dependencies.ts`), so nothing
 *     here has to touch the connector config.
 *   - **Sign-in is refused:** `issueSession` refuses a deactivated account, and
 *     `deactivateUser` revokes the refresh tokens and API keys that exist.
 *
 * ## Order
 *
 * Archive and switch off first, mark the account deactivated last. If
 * Antiphony cannot list the prompts, the request fails with nothing marked, and
 * the person can simply try again; every step is idempotent. The other order
 * would leave a deactivated account with live prompts and no way for its
 * owner, now signed out, to finish the job.
 */

/** Antiphony's page cap for `GET /posts`. */
const PAGE_SIZE = 100;

/**
 * A ceiling on pages, so a cursor that never ends cannot loop forever. 100
 * pages is 10,000 prompts, far beyond any account; hitting it fails the
 * request rather than deactivating with prompts still live.
 */
const MAX_PAGES = 100;

export type DeactivationResult =
    | { ok: true; archivedPrompts: number }
    | { ok: false; reason: 'prompts_unavailable'; upstreamStatus: number };

/**
 * Every prompt `uid` owns, by post id. Pages `GET /api/v1/posts?kind=prompt`
 * with the owner as acting actor: the same call as the owner's own prompt
 * list, which returns their prompts by construction. `viewer.isAuthor` is
 * checked anyway, so a change upstream cannot make this archive someone
 * else's prompt. Also used by account erasure (`account-erasure.ts`), which
 * runs outside a request and passes a null context.
 */
export async function listOwnedPromptIds(
    c: Context | null,
    uid: string,
): Promise<{ ok: true; ids: string[] } | { ok: false; status: number }> {
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        const qs = new URLSearchParams({ kind: 'prompt', limit: String(PAGE_SIZE) });
        if (cursor) qs.set('cursor', cursor);
        const res = await callAntiphonyJson<{ items: AntiphonyPostView[]; nextCursor: string | null }>(
            c,
            'GET',
            `/api/v1/posts?${qs.toString()}`,
            { actingActor: uid },
        );
        if (!res.ok || !res.data) return { ok: false, status: res.status };
        for (const item of res.data.items) {
            if (item.kind === 'prompt' && item.viewer?.isAuthor === true) ids.push(postIdFromUri(item.uri));
        }
        cursor = res.data.nextCursor;
        if (!cursor) return { ok: true, ids };
    }
    return { ok: false, status: 502 };
}

export async function deactivateAccount(c: Context, uid: string): Promise<DeactivationResult> {
    const listed = await listOwnedPromptIds(c, uid);
    if (!listed.ok) {
        logger.warn(
            { requestId: c.get('requestId'), uid, upstreamStatus: listed.status },
            '[account] deactivation stopped: could not list the prompts to archive',
        );
        return { ok: false, reason: 'prompts_unavailable', upstreamStatus: listed.status };
    }

    await setPromptStatuses(listed.ids, 'archived');
    await deleteAllPushDevices(uid);
    await deactivateUser(uid);

    logger.info(
        { requestId: c.get('requestId'), uid, archivedPrompts: listed.ids.length },
        '[account] deactivated',
    );
    return { ok: true, archivedPrompts: listed.ids.length };
}
