import type { Context } from 'hono';
import { XRPC_NSID } from 'shared/nsid';
import { DeletePostResultSchema, type DeletedPostRef } from 'shared/types/deletion';
import { callAntiphonyJson } from './antiphony-client.js';
import { callAntiphonyXrpc } from './antiphony-xrpc.js';
import { postIdFromUri, type AntiphonyPostView } from './antiphony-post-view.js';
import { errorEnvelope } from './error-envelope.js';
import { logger } from './logger.js';
import { deletePostAppState, forgetReplyCounters } from './ports/bindings.js';

/**
 * A listener deletes their own reply (`specs/drafts/partner-readiness.md`
 * § 2.4), behind `DELETE /api/v1/replies/{replyId}`.
 *
 * ## Who may
 *
 * The replier, and only the replier. Antiphony enforces tenancy and nothing
 * else (its `specs/deletion.md` § 5), so the check is ours: the reply is read
 * with the caller as acting actor, and `viewer.isAuthor` on a REPLY means "the
 * viewer wrote it", which is exactly the actor wanted here. That is the
 * opposite of `reply-ownership.ts`, whose writers belong to the prompt owner.
 * A prompt owner who wants a reply gone archives it; deleting a listener's
 * recording is the listener's call.
 *
 * ## Order
 *
 * Antiphony first, then the app state. The other order would strip a reply of
 * its notes and counters and then, on an upstream failure, leave it live. This
 * way a failure after the upstream delete leaves orphaned rows about a post
 * that no longer exists, and the retry clears them: Antiphony answers a read
 * of the deleted reply with `410`, which lands in the `already-deleted` branch
 * below.
 *
 * ## The counters
 *
 * The prompt's `reply_count` and the replier's People row are decremented only
 * by the call that actually removed the reply, never by a repeat, so a retry
 * cannot count it twice. A repeat removes only the reply's enrichment row,
 * which is harmless for any caller: the post it describes is gone.
 */

/** Bounded paging of one subtree. A reply has no replies today, so this is one call in practice. */
const MAX_DELETE_CALLS = 20;

type ErrorEnvelope = ReturnType<typeof errorEnvelope>;

export type ReplyDeletionResult =
    | { ok: true; status: 'deleted' | 'already-deleted' }
    | { ok: false; status: number; errorBody: ErrorEnvelope };

export async function deleteOwnReply(c: Context, replyId: string, uid: string): Promise<ReplyDeletionResult> {
    const path = `/api/v1/posts/${encodeURIComponent(replyId)}`;
    const target = await callAntiphonyJson<AntiphonyPostView>(c, 'GET', path, { actingActor: uid });

    if (!target.ok || !target.data) {
        if (target.deleted) {
            // Antiphony 410 does not disclose authorship, so answer 404 rather
            // than exposing whether an arbitrary postId was deleted vs absent.
            return {
                ok: false,
                status: 404,
                errorBody: errorEnvelope(c, 'Reply not found'),
            };
        }
        return {
            ok: false,
            status: target.status || 502,
            errorBody: target.errorBody ?? errorEnvelope(c, 'Reply not found'),
        };
    }

    const reply = target.data;
    if (reply.kind !== 'reply') {
        return { ok: false, status: 404, errorBody: errorEnvelope(c, 'Reply not found') };
    }
    if (reply.viewer?.isAuthor !== true) {
        return { ok: false, status: 403, errorBody: errorEnvelope(c, 'Only the person who recorded a reply can delete it') };
    }

    const removed: DeletedPostRef[] = [];
    let removedTarget = false;
    for (let call = 0; ; call++) {
        if (call >= MAX_DELETE_CALLS) {
            logger.error({ requestId: c.get('requestId'), replyId }, '[reply-deletion] subtree did not finish');
            return { ok: false, status: 502, errorBody: errorEnvelope(c, 'Antiphony upstream error') };
        }
        const res = await callAntiphonyXrpc(
            c,
            {
                type: 'procedure',
                nsid: XRPC_NSID.DeletePost,
                input: { id: replyId, replies: 'delete' },
            },
            DeletePostResultSchema,
            { actingActor: uid },
        );
        if (!res.ok) {
            return {
                ok: false,
                status: res.kind === 'invalid' ? 502 : res.status || 502,
                errorBody: errorEnvelope(
                    c,
                    res.kind === 'xrpc' ? res.message : 'Antiphony upstream error',
                ),
            };
        }
        if (res.data.deleted.length > 0) {
            await deletePostAppState(res.data.deleted.map((p) => p.postId));
            removed.push(...res.data.deleted);
        }
        if (res.data.status === 'deleted') removedTarget = true;
        if (res.data.complete) break;
    }

    if (removedTarget) {
        const rootUri = reply.record.reply?.root?.uri;
        if (rootUri) await forgetCountersBestEffort(c, postIdFromUri(rootUri), uid);
    }

    logger.info(
        { requestId: c.get('requestId'), replyId, removed: removed.length },
        '[reply-deletion] listener deleted their reply',
    );
    return { ok: true, status: removedTarget ? 'deleted' : 'already-deleted' };
}

/**
 * Decrement what creating the reply incremented. Best-effort: the reply is
 * already gone, and a counter one too high is a cosmetic defect that must not
 * turn a successful delete into an error the listener would retry.
 */
async function forgetCountersBestEffort(c: Context, rootPostId: string, uid: string): Promise<void> {
    try {
        // The People row belongs to the prompt owner, whose uid only the root
        // carries. A deleted root (410, now 404) just skips that half.
        const root = await callAntiphonyJson<AntiphonyPostView>(
            c,
            'GET',
            `/api/v1/posts/${encodeURIComponent(rootPostId)}`,
            { actingActor: uid },
        );
        await forgetReplyCounters({
            rootPostId,
            ownerUid: root.ok ? root.data?.authorId : undefined,
            replierUid: uid,
        });
    } catch (err) {
        logger.error({ err, requestId: c.get('requestId'), rootPostId }, '[reply-deletion] counter update failed');
    }
}
