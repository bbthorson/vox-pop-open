import type { Context } from 'hono';
import { getAntiphonyPost } from './antiphony-client.js';
import type { AntiphonyPostView } from './antiphony-post-view.js';
import { postIdFromUri } from './space-uri.js';
import { errorEnvelope } from './error-envelope.js';
import { canHearReplies, resolveReplyAccess } from './reply-access.js';

/**
 * Author-tier guard for the reply app-action writers (Stream 4 F4). A reply's
 * app-enrichment (notes / inbox status / read-state) is owned by the PROMPT
 * author — the thread-root author, i.e. the reply's recipient — NOT the replier.
 * Antiphony's `viewer.isAuthor` on a reply means "is the viewer the replier",
 * which is the wrong actor here, so we resolve the thread root and check
 * ownership there.
 *
 * Costs one Antiphony read for the target post, plus one for the root when the
 * target is a reply (the common case) — writes are rare, so the extra hop is
 * cheap and keeps actor↔author mapping Antiphony's concern (we never compare
 * ids ourselves). Any upstream failure is relayed; a non-owner gets 403.
 *
 * Two entry points over one implementation: `assertViewerOwnsThreadRoot` for
 * callers that only need the yes/no, and `loadOwnedThreadContext` for callers
 * that also want the posts the check already fetched (the reply-download route
 * needs the reply's audio URL and the prompt's title).
 */

/** The project error-envelope shape (what `errorEnvelope` and Antiphony relays
 *  produce) — kept concrete so route handlers can pass it straight to
 *  `c.json(errorBody, status)` against their declared error responses. */
type ErrorEnvelope = ReturnType<typeof errorEnvelope>;

export type OwnershipResult = { ok: true } | { ok: false; status: number; errorBody: ErrorEnvelope };

/**
 * The same guard, but handing back the posts it had to read anyway.
 *
 * `assertViewerOwnsThreadRoot` throws away two hydrated views on every call.
 * That is fine for the app-action writers (they only need a yes/no), but a
 * caller that then wants the reply's audio or the prompt's title would have to
 * fetch both a second time. This returns them instead; the boolean-only guard
 * below is a thin wrapper so neither behaviour drifts from the other.
 */
type ThreadContextResult =
    | { ok: true; target: AntiphonyPostView; root: AntiphonyPostView }
    | { ok: false; status: number; errorBody: ErrorEnvelope };

export async function assertViewerOwnsThreadRoot(
    c: Context,
    postId: string,
    viewerUid: string,
): Promise<OwnershipResult> {
    const ctx = await loadOwnedThreadContext(c, postId, viewerUid);
    return ctx.ok ? { ok: true } : ctx;
}

export async function loadOwnedThreadContext(
    c: Context,
    postId: string,
    viewerUid: string,
): Promise<ThreadContextResult> {
    return loadThreadContext(c, postId, viewerUid, { allowOrgMembers: false });
}

/**
 * {@link loadOwnedThreadContext} for a READ of the reply's audio rather than a
 * write to the prompt owner's state: also lets in a member of the prompt's org,
 * who hears every org prompt's replies (`specs/organizations.md` § 3,
 * `reply-access.ts`). The reply download and the download-token redemption use
 * it; the app-action writers (notes, read state, inbox status) stay owner-only.
 */
export async function loadHearableThreadContext(
    c: Context,
    postId: string,
    viewerUid: string,
): Promise<ThreadContextResult> {
    return loadThreadContext(c, postId, viewerUid, { allowOrgMembers: true });
}

async function loadThreadContext(
    c: Context,
    postId: string,
    viewerUid: string,
    opts: { allowOrgMembers: boolean },
): Promise<ThreadContextResult> {
    const target = await getAntiphonyPost(c, postId, { actingActor: viewerUid });
    if (!target.ok || !target.data) {
        return {
            ok: false,
            status: target.status || 404,
            errorBody: target.errorBody ?? errorEnvelope(c, 'Post not found'),
        };
    }

    // A reply carries its thread root; a prompt IS its own root. Resolve the
    // root ONLY from a reply's `reply.root.uri` — never let a missing uri fall
    // back to the target's own id, which for a reply would check the replier's
    // `viewer.isAuthor` and wrongly authorize the replier over the prompt owner.
    if (target.data.kind === 'reply' && !target.data.record.reply?.root?.uri) {
        return {
            ok: false,
            status: 502,
            errorBody: errorEnvelope(c, 'Malformed reply post: missing thread root reference'),
        };
    }
    const rootUri = target.data.kind === 'reply' ? target.data.record.reply?.root?.uri : undefined;
    const rootId = rootUri ? postIdFromUri(rootUri) : postId;

    let rootView = target.data;
    if (rootId !== postId) {
        const root = await getAntiphonyPost(c, rootId, { actingActor: viewerUid });
        if (!root.ok || !root.data) {
            return {
                ok: false,
                status: root.status || 502,
                errorBody: root.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
            };
        }
        rootView = root.data;
    }

    const allowed =
        rootView.viewer?.isAuthor === true ||
        (opts.allowOrgMembers && canHearReplies(await resolveReplyAccess(rootView, viewerUid)));
    if (!allowed) {
        return { ok: false, status: 403, errorBody: errorEnvelope(c, 'Only the prompt owner can modify this reply') };
    }
    return { ok: true, target: target.data, root: rootView };
}
