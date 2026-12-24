import { randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { XRPC_NSID } from 'shared/nsid';
import { StrongRefSchema, type AudioEmbed, type ReplyRef, type StrongRef } from 'shared/types/audio';
import type { AntiphonyPostView } from './antiphony-post-view.js';
import { postIdFromUri } from './space-uri.js';
import { getAntiphonyPost, type AntiphonyResult } from './antiphony-client.js';
import {
    buildRemoteAudioPostRecord,
    getRemotePost,
    registerRemotePost,
    remotePostViewToAntiphonyPostView,
} from './antiphony-remote-posts.js';
import { callAntiphonyXrpc } from './antiphony-xrpc.js';
import {
    createGroupReplyRecord,
    ensureGroupReplySpace,
    isRetryableGroupHostError,
} from './atmosphere-groups/client.js';
import { recordGroupWriteError, restoreGroupSession } from './atmosphere-groups/oauth.js';
import { queueGroupReply, queueGroupReplyRemoval, tryQueuedGroupWrite } from './atmosphere-groups/queue.js';
import { uploadRecordAudio } from './atmosphere-groups/record-audio.js';
import { errorEnvelope } from './error-envelope.js';
import { actingIdentity } from './acting-identity.js';
import { ensureReplySpace } from './reply-space.js';
import { runAfterResponse } from './after-response.js';
import { runReplyFollowUps } from './reply-follow-ups.js';
import {
    getOrgGroup,
    getOrgPromptOwnership,
    getPromptAppState,
    recordOrgRemoteReply,
    setOrgPromptReplySpaceUri,
} from './ports/bindings.js';
import { denoiseClassForOrg, denoiseClassForUser } from './denoise-class.js';
import { logger } from './logger.js';
import { isPromptGoneToPublic } from './public-prompt.js';

/**
 * Shared create-reply orchestration (F3 "write ops"), used by both the
 * user-auth (`replies.ts`) and system-auth (`replies-system.ts`) routes so
 * apps/telephony and apps/web go through identical logic.
 */

interface CreateReplyInput {
    /** The resolved author uid — the BFF's own end-user for `/replies`, or the
     *  caller-supplied resolved uid for `/system/replies` (telephony resolves
     *  phone → uid via `call-forwarding-lookup.ts` before calling in). */
    authorUid: string;
    /** The post id being replied to. Must be a prompt; a reply is refused (403). */
    parentPostId: string;
    text: string;
    embed?: AudioEmbed;
    langs?: string[];
    selfLabels?: string[];
    idempotencyKey?: string;
}

/**
 * Derive the `reply` StrongRefs Antiphony's `POST /api/v1/posts` requires
 * from the resolved parent view. `parent` = the post being directly
 * answered; `root` = the thread-top prompt (itself if the parent already IS
 * the prompt, else the parent's own `root` — this is what lets a reply-to-a-
 * reply keep pointing at the original prompt without the caller walking the
 * thread itself).
 *
 * Pure function — exported for standalone unit coverage independent of HTTP.
 */
export function resolveReplyRefs(parentView: AntiphonyPostView): ReplyRef {
    const parent: StrongRef = { uri: parentView.uri, cid: parentView.cid };
    const root: StrongRef =
        parentView.kind === 'reply' && parentView.record.reply ? parentView.record.reply.root : parent;
    return { root, parent };
}

/** `error.code` when the parent is a reply rather than a prompt. */
const REPLY_TO_REPLY_NOT_SUPPORTED = 'reply_to_reply_not_supported';

function replyDisabledMessage(reason: AntiphonyPostView['viewer']['replyDisabledReason']): string {
    if (reason === 'not_a_participant') return 'Only the thread participants can reply here';
    if (reason === 'unauthenticated') return 'You must be signed in to reply';
    return 'You cannot reply to this post';
}

const BASE32_SORTABLE = '234567abcdefghijklmnopqrstuvwxyz';
let lastTidUs = 0n;

function nextTid(): string {
    const nowUs = BigInt(Date.now()) * 1000n;
    lastTidUs = nowUs > lastTidUs ? nowUs : lastTidUs + 1n;
    const clockId = BigInt(randomBytes(2).readUInt16BE(0) & 0x3ff);
    let value = (lastTidUs << 10n) | clockId;
    let out = '';
    for (let i = 0; i < 13; i++) {
        out = BASE32_SORTABLE[Number(value & 0x1fn)] + out;
        value >>= 5n;
    }
    return out;
}

export async function createReplyOrchestrated(
    c: Context,
    input: CreateReplyInput,
): Promise<AntiphonyResult<{ postId: string }>> {
    const { authorUid, parentPostId, text, embed, langs, selfLabels, idempotencyKey } = input;
    const requestId = c.get('requestId');

    const ownership = await getOrgPromptOwnership(parentPostId);
    if (ownership?.remoteUri && ownership.groupDid) {
        return createGroupReplyOrchestrated(c, input, {
            orgId: ownership.orgId,
            authorUid: ownership.authorUid,
            groupDid: ownership.groupDid,
            remoteUri: ownership.remoteUri,
            replySpaceUri: ownership.replySpaceUri,
        });
    }

    const parentResult = await getAntiphonyPost(c, parentPostId, { actingActor: authorUid });
    if (!parentResult.ok) {
        // Re-shape rather than return `parentResult` verbatim — its generic
        // `data` type is `AudioPostView`, not this function's `{postId}`.
        return { ok: false, status: parentResult.status, errorBody: parentResult.errorBody };
    }
    const parentView = parentResult.data;
    if (!parentView) {
        return {
            ok: false,
            status: 404,
            errorBody: { success: false, error: { message: 'Post not found' }, requestId },
        };
    }

    // Only a prompt can be replied to, through every channel (the dashboard,
    // the capture page, voicemail). Antiphony would let a thread's two
    // participants continue a branch, but a reply's author need not be tied to
    // an atproto account, so who a reply-to-a-reply is FROM and who may hear it
    // are undecided (`specs/drafts/relationship-prompt-depth.md` § 8.2). No
    // client sends one today; this keeps it that way until that is designed.
    if (parentView.kind === 'reply') {
        return {
            ok: false,
            status: 403,
            errorBody: {
                success: false,
                error: { message: 'Replies can only be made to prompts', code: REPLY_TO_REPLY_NOT_SUPPORTED },
                requestId,
            },
        };
    }

    // Best-effort early rejection using the read-side viewer state Antiphony
    // already computes (`computeViewerState`) — faster feedback than waiting
    // on the write-time 403 below, which remains authoritative regardless.
    if (parentView.viewer.canReply === false) {
        return {
            ok: false,
            status: 403,
            errorBody: {
                success: false,
                error: { message: replyDisabledMessage(parentView.viewer.replyDisabledReason) },
                requestId,
            },
        };
    }

    const reply = resolveReplyRefs(parentView);

    // A prompt its owner has archived, or an operator has hidden
    // (`/admin/content/:postId/visibility`), takes no new replies, at any
    // depth, through any channel: the capture page, the API, and voicemail all
    // create through here. Archiving is documented as closing a prompt to new
    // replies, and the public read's 404 only enforced that for callers who
    // loaded the page first. No author exemption: closed means closed, and the
    // owner reopens a prompt by unarchiving it. Answered as the
    // 404 the public read gives, so a hidden prompt looks the same from every
    // side. Fails open, logged: a database blip must not drop a voicemail, and
    // the takedown's main job, hiding the page, does not depend on this check.
    try {
        const rootState = await getPromptAppState(postIdFromUri(reply.root.uri));
        if (isPromptGoneToPublic(rootState)) {
            return {
                ok: false,
                status: 404,
                errorBody: { success: false, error: { message: 'Post not found' }, requestId },
            };
        }
    } catch (err) {
        logger.error({ err, requestId, parentPostId }, '[reply-creation] prompt-state check failed; allowing the reply');
    }

    // Opt into Antiphony transcription (tech-debt #8, archived to
    // docs/archive/tech-debt-resolved-2026H1.md). Antiphony's transcript is
    // the preferred source — `composeReplyViews` already reads it Antiphony-first
    // and treats our own enrichment record as the fallback — and it's the ONLY
    // input the Vox Pop scoring pipeline has, since that pipeline is text-in.
    // Without this key Antiphony transcribes nothing and every downstream AI
    // field stays empty forever.
    //
    // Not awaited into anything: the transcript is `pending` at create-receipt,
    // never `ready`. `enqueueReplyEnrichment` below owns the wait.
    //
    // `denoise` matters most for the channel that produces the worst audio: a
    // phone call. Telephony replies arrive as 8kHz µ-law over whatever line the
    // caller happened to be on. Nothing in THIS repo denoises; the platform
    // does, when asked. Every reply asks: the reply's author is the audience
    // member, who can never be the payer. Which denoiser follows the prompt
    // owner's plan (`lib/denoise-class.ts`): RNNoise for Hobby, ElevenLabs for
    // Creator Pro (`audio.voice-isolation`).
    //
    // Opting in at create time rather than via `PATCH /api/v1/posts/{postId}`:
    // that endpoint is author-only, and for a voicemail the author is the
    // CALLER, not the prompt owner — the BFF holds no acting actor for them
    // after the fact. Here we already act as the author (`actingActor` below).
    // `actingIdentity` rather than a bare `actingActor`: a post CREATE also
    // asserts the author's AT Proto DID when one is linked. For a voicemail the
    // author is the CALLER — a phone-minted uid with no DID — so this resolves
    // to nothing extra there, which is correct (see lib/acting-identity.ts).
    const identity = await actingIdentity(authorUid);
    // The parent is always the prompt (replies to replies are refused above),
    // and its author pays for its replies.
    const denoise = await denoiseClassForUser(parentView.authorId);
    const body = {
        text,
        embed,
        reply,
        langs,
        selfLabels,
        processing: { transcribe: true, denoise: true, classes: { denoise } },
    };

    // Every reply goes in its prompt's reply space (`lib/reply-space.ts`), keyed
    // by the THREAD ROOT, so a reply-to-a-reply lands where its parent is (which
    // Every reply lives in its thread-root prompt's reply space on Antiphony
    // (`audio.voxpop.space.replies/{promptRkey}`, managing-app policies). Fail
    // closed when the space cannot be ensured rather than downgrading a private
    // reply to a flat public post, and never retry flat on 400: reply audio
    // must be uploaded with `parentPostId` into the reply space.
    const space = await ensureReplySpace(c, postIdFromUri(reply.root.uri));
    if (!space) {
        return { ok: false, status: 502, errorBody: errorEnvelope(c, 'Reply space unavailable') };
    }

    const createResult = await callAntiphonyXrpc(
        c,
        { type: 'procedure', nsid: XRPC_NSID.CreatePost, input: { ...body, space } },
        StrongRefSchema,
        { ...identity, idempotencyKey },
    );

    if (!createResult.ok) {
        const status = createResult.kind === 'invalid' ? 502 : createResult.status || 502;
        const message = createResult.kind === 'xrpc' ? createResult.message : 'Antiphony upstream error';
        return { ok: false, status, errorBody: errorEnvelope(c, message) };
    }

    const postId = postIdFromUri(createResult.data.uri);

    // Off the response path, but registered with `runAfterResponse` so the
    // Worker does not tear it down once the response is sent.
    runAfterResponse(
        c,
        runReplyFollowUps({
            postId,
            promptPostId: postIdFromUri(reply.root.uri),
            promptUri: parentView.uri,
            promptAuthorUid: parentView.authorId,
            authorUid,
            requestId,
        }),
    );

    return { ok: true, status: createResult.status, data: { postId } };
}

/**
 * Reply creation path for group-hosted org prompts (Phase 6 M2).
 *
 * Writes the reply record into the org prompt's private reply space on the
 * group host (`com.atproto.space.createRecord` with `repo: groupDid`), then
 * push-registers it with Antiphony (`bytesFrom: 'upload'`) and stores reply
 * attribution in `org_remote_replies`.
 *
 * Anything that may work later (the org's group session is broken, or the host
 * or Antiphony is failing) queues the reply in `org_group_write_queue` instead,
 * and the listener is told it was received: `atmosphere-groups/queue.ts`
 * finishes it. Only a refusal of the reply itself is an error.
 */
async function createGroupReplyOrchestrated(
    c: Context,
    input: CreateReplyInput,
    prompt: {
        orgId: string;
        authorUid: string;
        groupDid: string;
        remoteUri: string;
        replySpaceUri?: string;
    },
): Promise<AntiphonyResult<{ postId: string }>> {
    const { authorUid, parentPostId, text, embed, langs, selfLabels, idempotencyKey } = input;
    const requestId = c.get('requestId');

    // A remote post is a registration of audio; Antiphony refuses one without.
    if (!embed) {
        return { ok: false, status: 400, errorBody: errorEnvelope(c, "Replies to this organization's prompts need audio") };
    }

    const remoteParent = await getRemotePost(c, prompt.remoteUri);
    if (!remoteParent.ok) {
        const status = remoteParent.kind === 'invalid' ? 502 : remoteParent.status || 502;
        const message = remoteParent.kind === 'xrpc' ? remoteParent.message : 'Antiphony upstream error';
        return { ok: false, status, errorBody: errorEnvelope(c, message) };
    }

    const parentView = remotePostViewToAntiphonyPostView(remoteParent.data, {
        authorId: prompt.authorUid,
        viewerUid: authorUid,
        canReply: true,
    });

    if (parentView.kind === 'reply') {
        return {
            ok: false,
            status: 403,
            errorBody: {
                success: false,
                error: { message: 'Replies can only be made to prompts', code: REPLY_TO_REPLY_NOT_SUPPORTED },
                requestId,
            },
        };
    }

    const reply = resolveReplyRefs(parentView);
    const rootPostId = postIdFromUri(reply.root.uri);

    try {
        const rootState = await getPromptAppState(rootPostId);
        if (isPromptGoneToPublic(rootState)) {
            return {
                ok: false,
                status: 404,
                errorBody: { success: false, error: { message: 'Post not found' }, requestId },
            };
        }
    } catch (err) {
        logger.error({ err, requestId, parentPostId }, '[reply-creation] prompt-state check failed; allowing the reply');
    }

    const identity = await actingIdentity(authorUid);
    const record = buildRemoteAudioPostRecord({ text, embed, reply, langs, selfLabels });
    const rkey = nextTid();
    const queueAndAccept = async (reason: string): Promise<AntiphonyResult<{ postId: string }>> => {
        logger.warn({ requestId, orgId: prompt.orgId, parentPostId, rkey, reason }, '[reply-creation] queueing group reply');
        await queueGroupReply({
            rkey,
            orgId: prompt.orgId,
            promptPostId: rootPostId,
            groupDid: prompt.groupDid,
            authorUid,
            authorDid: identity.actingActorDid,
            record,
        });
        return { ok: true, status: 200, data: { postId: rkey } };
    };
    /** Queue what may work later; hand back what the host refused. */
    const queueOrFail = async (
        step: string,
        res: { status: number; message: string; sessionBroken: boolean },
    ): Promise<AntiphonyResult<{ postId: string }>> => {
        if (isRetryableGroupHostError(res)) return queueAndAccept(`${step} failed with ${res.status}: ${res.message}`);
        logger.error({ requestId, orgId: prompt.orgId, parentPostId, step, reason: res.message }, '[reply-creation] group reply refused');
        return { ok: false, status: 502, errorBody: errorEnvelope(c, res.message) };
    };

    const group = await getOrgGroup(prompt.orgId);
    if (!group || group.sessionStatus !== 'active') {
        return queueAndAccept(group ? `group session status is ${group.sessionStatus}` : 'group disconnected');
    }
    if (group.groupDid !== prompt.groupDid) {
        return queueAndAccept(`the org is now linked to ${group.groupDid}`);
    }

    const origin = new URL(c.req.url).origin;
    let session: Awaited<ReturnType<typeof restoreGroupSession>>;
    try {
        session = await restoreGroupSession(group.groupDid, { origin });
    } catch (err) {
        return queueAndAccept(`restoring the group session failed: ${err instanceof Error ? err.message : 'unknown'}`);
    }
    if (!session) {
        await recordGroupWriteError(prompt.orgId, 401, 'Group OAuth session missing or expired');
        return queueAndAccept('group session missing or expired');
    }

    const uploaded = await uploadRecordAudio({ c, session, orgId: prompt.orgId, embed, actingActor: authorUid });
    if (!uploaded.ok) return queueOrFail('uploadRecordAudio', uploaded);

    let spaceUri = prompt.replySpaceUri;
    if (!spaceUri) {
        const ensured = await ensureGroupReplySpace({
            session,
            orgId: prompt.orgId,
            groupDid: prompt.groupDid,
            promptRkey: rootPostId,
        });
        if (!ensured.ok) return queueOrFail('ensureGroupReplySpace', ensured);
        spaceUri = ensured.data.spaceUri;
        await setOrgPromptReplySpaceUri(rootPostId, spaceUri).catch(() => undefined);
    }

    const created = await createGroupReplyRecord({
        session,
        orgId: prompt.orgId,
        groupDid: prompt.groupDid,
        spaceUri,
        rkey,
        record,
    });
    if (!created.ok) return queueOrFail('createGroupReplyRecord', created);

    const registered = await registerRemotePost(
        c,
        {
            uri: created.data.uri,
            cid: created.data.cid,
            record,
            bytesFrom: 'upload',
            // An org prompt's replies are paid for by the org (lib/denoise-class.ts).
            processing: { transcribe: true, denoise: true, classes: { denoise: await denoiseClassForOrg(prompt.orgId) } },
        },
        { idempotencyKey },
    );
    if (!registered.ok) {
        const status = registered.kind === 'invalid' ? 502 : registered.status || 502;
        const message = registered.kind === 'xrpc' ? registered.message : 'Antiphony upstream error';
        if (isRetryableGroupHostError({ status, sessionBroken: false })) {
            return queueAndAccept(`registerRemotePost failed with ${status}: ${message}`);
        }
        // Refused for good. The listener hears it failed, so the host must not
        // keep a copy nobody here knows about.
        await queueGroupReplyRemoval({
            postId: rkey,
            orgId: prompt.orgId,
            promptPostId: rootPostId,
            groupDid: prompt.groupDid,
            spaceUri,
        });
        await tryQueuedGroupWrite(prompt.orgId, rkey, { origin });
        return { ok: false, status, errorBody: errorEnvelope(c, message) };
    }

    const postId = postIdFromUri(created.data.uri);
    await recordOrgRemoteReply({
        postId,
        orgId: prompt.orgId,
        promptPostId: rootPostId,
        groupDid: prompt.groupDid,
        spaceUri,
        remoteUri: created.data.uri,
        remoteCid: created.data.cid,
        authorUid,
        ...(identity.actingActorDid ? { authorDid: identity.actingActorDid } : {}),
    });

    runAfterResponse(
        c,
        runReplyFollowUps({
            postId,
            promptPostId: rootPostId,
            promptUri: parentView.uri,
            promptAuthorUid: parentView.authorId,
            authorUid,
            requestId,
        }),
    );

    return { ok: true, status: 200, data: { postId } };
}
