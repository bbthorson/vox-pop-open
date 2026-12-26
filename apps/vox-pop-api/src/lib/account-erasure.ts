import { XRPC_NSID } from 'shared/nsid';
import { EraseAuthorResultSchema, type EraseAuthorResult, type RepliesPolicy } from 'shared/types/deletion';
import { callAntiphonyXrpc } from './antiphony-xrpc.js';
import { unregisterRemotePost } from './antiphony-remote-posts.js';
import { replySpaceUriForGroup } from './atmosphere-groups/client.js';
import {
    isRemotePostAbsent,
    queueGroupReplyRemoval,
    queuedReplyTarget,
    tryQueuedGroupWrite,
} from './atmosphere-groups/queue.js';
import { listOwnedPromptIds } from './account-deactivation.js';
import { erasePrivatePrompts } from './private-prompts.js';
import { deleteReplySpace } from './reply-space.js';
import { logger } from './logger.js';
import {
    avatarStore,
    beginAdminAudit,
    completeAdminAudit,
    deleteOAuthSessionForDid,
    deleteOrgRemoteReply,
    deletePostAppState,
    deleteUserRows,
    detachKeptReplies,
    getLinkedDid,
    finishOrgGroupWrite,
    listOrgRemoteRepliesByAuthor,
    listQueuedOrgRepliesByAuthor,
    type UserRowCounts,
} from './ports/bindings.js';

/**
 * Account erasure, on request only (`specs/drafts/partner-readiness.md` § 2.4,
 * decisions 2 and 3 in § 8). Nothing calls this automatically: an operator
 * runs it when someone asks, by the route the privacy page gives, and it must
 * finish within the 30 days that page promises. Two entry points: the admin
 * console's `POST /admin/users/:uid/erase` (`adapters/inbound/rest/admin.ts`),
 * which runs inside the Worker and so holds the app's Antiphony signing key,
 * and `scripts/erase-account.ts` for a shell that holds it.
 *
 * ## What it removes, in order
 *
 * 0. **Private prompts they sent or were sent**, with any reply, whoever
 *    recorded it (`docs/decisions/private-prompts.md`).
 * 1. **Everything the user posted, on Antiphony.** `POST
 *    /api/v1/authors/{uid}/erase` with `replies: keep-with-did`, looped until
 *    `complete` (Antiphony's `specs/deletion.md` § 4.2). Their prompts and
 *    replies go, and so do other people's replies below their prompts, except
 *    a reply whose listener linked an AT Protocol identity (its `authorDid`).
 *    That reply is kept, with its URI, CID and reply space, and a parent
 *    StrongRef that no longer resolves (decision 2).
 * 2. **Vox Pop's state about those posts**, page by page as Antiphony reports
 *    them: enrichment, prompt state, voicemail routing, staged uploads. For a
 *    kept reply, the erased creator's enrichment of it, which is what ties it
 *    to their inbox (`erasure-store.ts`).
 * 3. **The reply spaces of the erased prompts.** Empty ones are deleted; one
 *    holding a kept reply answers `409 SPACE_NOT_EMPTY` and stays.
 * 4. **Avatars in R2**, every one the user ever uploaded.
 * 5. **Every Postgres row keyed to the user**, ending with the `users` row,
 *    which cascades to the rest (`deleteUserRows`).
 *
 * Antiphony before Postgres, so a run that fails partway leaves an account the
 * operator can still find and re-run against, not posts with no owner here.
 *
 * ## Retrying
 *
 * Every step is idempotent, including on Antiphony's side: an erase call after
 * completion answers `complete: true` with empty lists. So each upstream call
 * is retried in place with backoff, and a run that still fails is simply run
 * again; it picks up where the last one stopped.
 *
 * One gap that re-running cannot close by itself: if a page's response is lost
 * after Antiphony deleted its posts, the next call won't list them again. Two
 * things cover it. The user's prompts are listed before erasing starts, and
 * their state (and every reply's enrichment grouped under them) is removed
 * from that list as well; and the `users` cascade takes everything keyed to
 * the user. What remains uncovered is the enrichment row of one of the user's
 * own replies on someone else's prompt, in a lost page: that creator's notes
 * about a reply that no longer exists, readable nowhere because the reply
 * can't be fetched.
 *
 * ## The audit record
 *
 * One `admin_audit` row per run: the operator's DID, the opaque uid, and on
 * completion the deleted posts' URIs (made of DIDs, an NSID, a space key and
 * a TID: no content) plus counts. No phone number, email, handle, name,
 * transcript or audio reference is written.
 *
 * The uid is stored as is, deliberately (decided 2026-10-28):
 *
 * - After erasure nothing in Vox Pop maps it to a person: the `users` row
 *   holding the phone, email and DID is gone, so it is an id for nobody.
 * - Hashing it would not remove it from anywhere. A uid is a random id
 *   anyone holding it could hash again, so an unkeyed hash is the same
 *   value by another name. And the same uid stays on Antiphony as the
 *   `rootAuthorId` facet of every reply kept under decision 2 (Antiphony
 *   `specs/deletion.md` § 3.3).
 * - It is what makes the record useful: a re-run, a dispute, or a kept
 *   reply naming that uid can be matched to "erased on this date, by this
 *   operator".
 */

const REPLIES_POLICY: RepliesPolicy = 'keep-with-did';
const PAGE_LIMIT = 100;
/** A ceiling on pages: 1,000 × 100 posts. Hitting it fails the run rather than looping forever. */
const MAX_PAGES = 1_000;
const DEFAULT_ATTEMPTS = 5;

interface EraseAccountOptions {
    uid: string;
    /** The operator running the job, recorded in the audit row. */
    operatorDid: string;
    /** Correlates the audit row and the logs. */
    requestId: string;
    /**
     * Why, for the audit row. The console passes the operator's own; the
     * scripts take the default, the on-request erasure the privacy page offers.
     */
    reason?: string;
    /** Per upstream call. Defaults to 5. */
    maxAttempts?: number;
    /** Injected so tests don't wait out the backoff. */
    sleep?: (ms: number) => Promise<void>;
}

export interface ErasureReport {
    auditId: string;
    deletedPosts: number;
    deletedPrompts: number;
    keptReplies: number;
    spaces: { deleted: number; absent: number; keptNonEmpty: number };
    avatarsDeleted: number;
    /** Replies erased here that a group host hasn't given up yet; the hourly sweep retries them. */
    pendingHostDeletes: number;
    /** Prompts to one person that they sent or were sent, replies included. */
    privatePromptsDeleted: number;
    rows: UserRowCounts;
}

/** A step that failed after every retry. The run can be started again. */
export class ErasureIncompleteError extends Error {
    constructor(
        message: string,
        readonly auditId: string,
    ) {
        super(message);
        this.name = 'ErasureIncompleteError';
    }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 4xx other than 408 and 429 won't change on a retry. */
const retryable = (status: number) => status >= 500 || status === 408 || status === 429 || status === 0;

export async function eraseAccount(opts: EraseAccountOptions): Promise<ErasureReport> {
    const { uid, requestId } = opts;
    const maxAttempts = opts.maxAttempts ?? DEFAULT_ATTEMPTS;
    const sleep = opts.sleep ?? defaultSleep;
    const log = logger.child({ requestId, uid });

    const auditId = await beginAdminAudit({
        actorDid: opts.operatorDid,
        action: 'account.erase',
        targetType: 'user',
        targetId: uid,
        reason: opts.reason ?? 'Account erasure on request (partner-readiness decision 3)',
        requestId,
        params: { replies: REPLIES_POLICY },
    });
    const fail = (message: string): never => {
        log.error({ auditId }, `[erasure] ${message}`);
        throw new ErasureIncompleteError(message, auditId);
    };

    /** Run one upstream step, retrying a transient failure with backoff. */
    async function withRetry<T>(label: string, step: () => Promise<{ ok: true; value: T } | { ok: false; status: number }>): Promise<T> {
        for (let attempt = 1; ; attempt++) {
            const result = await step();
            if (result.ok) return result.value;
            if (!retryable(result.status) || attempt >= maxAttempts) {
                return fail(`${label} failed with status ${result.status} after ${attempt} attempt(s)`);
            }
            const delay = Math.min(30_000, 500 * 2 ** (attempt - 1));
            log.warn({ status: result.status, attempt, delay }, `[erasure] ${label} failed; retrying`);
            await sleep(delay);
        }
    }

    // The prompts, before erasing them: see "Retrying" above.
    const knownPrompts = await withRetry('listing prompts', async () => {
        const listed = await listOwnedPromptIds(null, uid);
        return listed.ok ? { ok: true as const, value: listed.ids } : listed;
    });

    // 0. Private prompts they sent or were sent, before the author erase below:
    // it would keep the other person's reply to a prompt that no longer exists,
    // and never touches a prompt someone else sent them.
    const linkedDid = await getLinkedDid(uid);
    const privatePromptsDeleted = await withRetry('deleting private prompts', async () => {
        try {
            const erased = await erasePrivatePrompts(uid, linkedDid);
            return erased.ok ? { ok: true as const, value: erased.deleted } : erased;
        } catch (err) {
            log.warn({ err }, '[erasure] deleting private prompts failed');
            return { ok: false as const, status: 503 };
        }
    });

    // 1–2. Erase on Antiphony, a page at a time, and the app state with it.
    const deletedUris: string[] = [];
    const erasedPrompts = new Set<string>(knownPrompts);
    let keptReplies = 0;
    const input = { authorId: uid, replies: REPLIES_POLICY, limit: PAGE_LIMIT };
    for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) fail('Antiphony erase did not complete within the page ceiling');
        const result: EraseAuthorResult = await withRetry('erase page', async () => {
            const res = await callAntiphonyXrpc(
                null,
                { type: 'procedure', nsid: XRPC_NSID.EraseAuthor, input },
                EraseAuthorResultSchema,
            );
            if (!res.ok) return { ok: false as const, status: res.kind === 'invalid' ? 502 : res.status };
            return { ok: true as const, value: res.data };
        });

        await withRetry('deleting post app state', async () => {
            try {
                await deletePostAppState(result.deleted.map((p) => p.postId));
                return { ok: true as const, value: undefined };
            } catch (err) {
                log.warn({ err }, '[erasure] deletePostAppState failed');
                return { ok: false as const, status: 503 };
            }
        });
        await withRetry('detaching kept replies', async () => {
            try {
                await detachKeptReplies(result.kept.map((p) => p.postId));
                return { ok: true as const, value: undefined };
            } catch (err) {
                log.warn({ err }, '[erasure] detachKeptReplies failed');
                return { ok: false as const, status: 503 };
            }
        });
        for (const p of result.deleted) {
            deletedUris.push(p.uri);
            if (p.kind === 'prompt') erasedPrompts.add(p.postId);
        }
        keptReplies += result.kept.length;
        if (result.complete) break;
    }
    await withRetry('deleting prompt app state', async () => {
        try {
            await deletePostAppState([...erasedPrompts]);
            return { ok: true as const, value: undefined };
        } catch (err) {
            log.warn({ err }, '[erasure] deletePostAppState (prompts) failed');
            return { ok: false as const, status: 503 };
        }
    });

    // 3. Reply spaces. A space holding a kept reply stays.
    const spaces = { deleted: 0, absent: 0, keptNonEmpty: 0 };
    for (const promptRkey of erasedPrompts) {
        const outcome = await withRetry('deleting a reply space', async () => {
            const res = await deleteReplySpace(null, promptRkey);
            return res.ok ? { ok: true as const, value: res.outcome } : res;
        });
        if (outcome === 'deleted') spaces.deleted++;
        else if (outcome === 'absent') spaces.absent++;
        else spaces.keptNonEmpty++;
    }

    // 4. Avatars. Every upload is `avatars/{uid}_{ts}.{ext}` (users-avatar.ts).
    const avatarsDeleted = await withRetry('deleting avatars', async () => {
        try {
            return { ok: true as const, value: await avatarStore.deleteByPrefix(`avatars/${uid}_`) };
        } catch (err) {
            log.warn({ err }, '[erasure] avatar delete failed');
            return { ok: false as const, status: 503 };
        }
    });

    // 4b. Any stored Atmosphere posting OAuth session (keyed by DID, not uid,
    // so the users cascade cannot remove it).
    if (linkedDid) {
        await withRetry('deleting Atmosphere posting session', async () => {
            try {
                await deleteOAuthSessionForDid(linkedDid);
                return { ok: true as const, value: undefined };
            } catch (err) {
                log.warn({ err }, '[erasure] deleteOAuthSessionForDid failed');
                return { ok: false as const, status: 503 };
            }
        });
    }

    // 4c. Replies on orgs' group hosts, and replies still queued for one. Each
    // becomes a queued removal that names no person, tried below and retried
    // hourly: a group session that is broken today must not keep the reply on
    // the host for good (`atmosphere-groups/queue.ts`).
    const { queuedReplies, remoteReplies } = await withRetry('listing remote replies', async () => {
        try {
            return {
                ok: true as const,
                value: {
                    queuedReplies: await listQueuedOrgRepliesByAuthor(uid),
                    remoteReplies: await listOrgRemoteRepliesByAuthor(uid),
                },
            };
        } catch (err) {
            log.warn({ err }, '[erasure] listing remote replies failed');
            return { ok: false as const, status: 503 };
        }
    });
    const removals: { orgId: string; postId: string }[] = [];
    for (const q of queuedReplies) {
        const target = queuedReplyTarget(q);
        if (!target) {
            // Unreadable, so it can never have been written.
            await finishOrgGroupWrite(q.id, 'reply');
            continue;
        }
        await queueGroupReplyRemoval({
            postId: q.id,
            orgId: q.orgId,
            promptPostId: q.promptPostId,
            groupDid: target.groupDid,
            spaceUri: replySpaceUriForGroup(target.groupDid, q.promptPostId),
        });
        removals.push({ orgId: q.orgId, postId: q.id });
    }
    for (const r of remoteReplies) {
        await withRetry('unregistering remote reply', async () => {
            const unreg = await unregisterRemotePost(null, r.remoteUri);
            if (unreg.ok || isRemotePostAbsent(unreg)) return { ok: true as const, value: undefined };
            return { ok: false as const, status: unreg.kind === 'invalid' ? 502 : unreg.status || 502 };
        });
        await queueGroupReplyRemoval(r);
        await deleteOrgRemoteReply(r.postId);
        await deletePostAppState([r.postId]);
        deletedUris.push(r.remoteUri);
        removals.push({ orgId: r.orgId, postId: r.postId });
    }
    let pendingHostDeletes = 0;
    for (const { orgId, postId } of removals) {
        if (!(await tryQueuedGroupWrite(orgId, postId))) pendingHostDeletes++;
    }
    if (pendingHostDeletes > 0) {
        log.warn({ auditId, pendingHostDeletes }, '[erasure] replies still on a group host; the hourly sweep will retry');
    }

    // 5. Every row keyed to the user, the `users` row last.
    const rows = await deleteUserRows(uid);

    const report: ErasureReport = {
        auditId,
        deletedPosts: deletedUris.length,
        deletedPrompts: erasedPrompts.size,
        keptReplies,
        spaces,
        avatarsDeleted,
        pendingHostDeletes,
        privatePromptsDeleted,
        rows,
    };
    await completeAdminAudit(auditId, {
        complete: true,
        deletedUris,
        deletedPosts: report.deletedPosts,
        deletedPrompts: report.deletedPrompts,
        keptReplies,
        spaces,
        avatarsDeleted,
        pendingHostDeletes,
        privatePromptsDeleted,
        rows,
    });
    log.info({ auditId, deletedPosts: report.deletedPosts, keptReplies }, '[erasure] account erased');
    return report;
}
