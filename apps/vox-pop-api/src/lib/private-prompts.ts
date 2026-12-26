import { createHash, randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { EMBED_NSID, SPACE_NSID, XRPC_NSID } from 'shared/nsid';
import { StrongRefSchema, type StrongRef } from 'shared/types/audio';
import type { BlobRef } from 'shared/types/blob';
import { DeletePostResultSchema } from 'shared/types/deletion';
import {
    PRIVATE_PROMPT_EXPIRY_DAYS,
    type PrivatePromptReceivedView,
    type PrivatePromptSender,
    type PrivatePromptSentView,
    type PrivateRecording,
} from 'shared/types/private-prompts';
import type { SpaceKey } from 'shared/types/spaces';
import type { ProfileView } from 'shared/types/views';
import { pushToUser } from '../adapters/outbound/push/push-to-user.js';
import { actingIdentity } from './acting-identity.js';
import {
    deleteAntiphonySpace,
    getAntiphonyPost,
    getAntiphonyPosts,
    putAntiphonySpace,
    uploadBlobToAntiphony,
} from './antiphony-client.js';
import type { AntiphonyPostView } from './antiphony-post-view.js';
import { antiphonyStubEnabled } from './antiphony-stub.js';
import { callAntiphonyXrpc } from './antiphony-xrpc.js';
import { resolveHandleToDid } from './atproto-handle-resolver.js';
import { DID_RE, HANDLE_RE, resolveAtprotoIdentifier } from './atproto-identity.js';
import { logger } from './logger.js';
import type { LinkedPrompt } from './private-prompt-access.js';
import {
    attachPrivatePromptReply,
    deletePrivatePromptRow,
    detachPrivatePromptReply,
    insertPrivatePrompt,
    listExpiredPrivatePrompts,
    listPrivatePromptsInvolving,
    type PrivatePrompt,
} from './ports/bindings.js';
import { postIdFromUri } from './space-uri.js';

/**
 * Private prompts to one person (`docs/decisions/private-prompts.md`): creating
 * them, answering them, deleting them, and showing them. **Who** may do any of it
 * is `private-prompt-access.ts`; the functions here assume it has been asked.
 *
 * ## Where the audio is
 *
 * Each prompt has a space of its own on Antiphony, holding the prompt and its
 * one reply. Audio in a space plays only from a URL that Antiphony signs for an
 * hour, and an anonymous read of either post finds nothing. The recording goes
 * into the space at its first upload, because Antiphony fixes a recording's
 * visibility then and never changes it.
 *
 * ## What it leaves out
 *
 * None of what an ordinary reply sets off (`reply-follow-ups.ts`): no scoring,
 * no People entry, no public counters. Noise removal is not asked for either,
 * since on some plans that sends the audio to another company. Transcription
 * follows the author's choice.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** What a route needs to answer a failure: a status it documents, and words for the person. */
export interface PrivatePromptFailure {
    ok: false;
    status: 400 | 404 | 409 | 502;
    message: string;
    code?: string;
}

const UNAVAILABLE: PrivatePromptFailure = {
    ok: false,
    status: 502,
    message: 'The recording could not be saved. Please try again.',
};

/** The website's origin. `PUBLIC_SITE_URL` is set only by `dev:stack`. */
function linkFor(token: string): string {
    const base = (process.env.PUBLIC_SITE_URL || 'https://voxpop.audio').replace(/\/+$/, '');
    return `${base}/private/${token}`;
}

// ---------------------------------------------------------------------------
// Recipient
// ---------------------------------------------------------------------------

export interface PrivatePromptRecipient {
    did: string;
    handle: string | null;
}

/**
 * The account a handle or DID names, or null.
 *
 * A handle is looked up at its source every time, never in our `users` table as
 * `resolveAtprotoIdentifier` does first. A stored handle can be out of date, and
 * here that would send a private recording to whoever used to have it. Local dev
 * has no network identities, so it falls back to the seeded accounts.
 */
export async function resolvePrivatePromptRecipient(identifier: string): Promise<PrivatePromptRecipient | null> {
    const cleaned = identifier.trim().replace(/^@/, '').toLowerCase();
    if (DID_RE.test(cleaned)) return { did: cleaned, handle: null };
    if (!HANDLE_RE.test(cleaned)) return null;
    const did = await resolveHandleToDid(cleaned);
    if (did) return { did, handle: cleaned };
    if (!antiphonyStubEnabled()) return null;
    const seeded = await resolveAtprotoIdentifier(cleaned);
    return seeded ? { did: seeded.did, handle: cleaned } : null;
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

interface RecordingUpload {
    file: File;
    mimeType: string;
    durationMs?: number;
}

/**
 * Store a recording in a private space.
 *
 * Antiphony keeps one copy of identical bytes, wherever they were first
 * uploaded, and answers with where that is. Bytes that already live somewhere
 * else can't be made private to this prompt, so anything but this space is
 * refused. It takes sending the same file twice; a fresh recording never hits it.
 */
async function uploadRecording(
    c: Context,
    uid: string,
    space: SpaceKey,
    recording: RecordingUpload,
): Promise<{ ok: true; blob: BlobRef } | PrivatePromptFailure> {
    const uploaded = await uploadBlobToAntiphony(c, {
        file: recording.file,
        filename: recording.file.name || 'audio',
        actingActor: uid,
        contentType: recording.mimeType,
        space,
    });
    if (!uploaded.ok || !uploaded.data) return UNAVAILABLE;
    const stored = uploaded.data.space;
    if (stored?.type !== space.type || stored.skey !== space.skey) {
        return {
            ok: false,
            status: 409,
            message: 'This audio file has been used before. Record it again to send it privately.',
            code: 'AUDIO_ALREADY_USED',
        };
    }
    return { ok: true, blob: uploaded.data.blob };
}

/**
 * Create a post in a private space. Sends Antiphony no idempotency key: after a
 * failure further on we delete the post, and a replayed key would then hand back
 * a reference to one that is gone. A lost answer leaves a post nobody can read.
 */
async function createPrivatePost(
    c: Context,
    uid: string,
    input: {
        space: SpaceKey;
        text: string;
        blob: BlobRef;
        durationMs?: number;
        transcribe: boolean;
        reply?: { root: StrongRef; parent: StrongRef };
    },
): Promise<string | null> {
    const { space, text, blob, durationMs, transcribe, reply } = input;
    const created = await callAntiphonyXrpc(
        c,
        {
            type: 'procedure',
            nsid: XRPC_NSID.CreatePost,
            input: {
                text,
                embed: {
                    $type: EMBED_NSID.Audio,
                    audio: blob,
                    ...(durationMs !== undefined ? { durationMs } : {}),
                },
                space,
                ...(reply ? { reply } : {}),
                ...(transcribe ? { processing: { transcribe: true } } : {}),
            },
        },
        StrongRefSchema,
        await actingIdentity(uid),
    );
    if (!created.ok) {
        logger.error(
            { requestId: c.get('requestId'), status: created.status, kind: created.kind },
            '[private-prompts] could not create the post',
        );
        return null;
    }
    return postIdFromUri(created.data.uri);
}

/**
 * A new prompt's space key. Derived from the request's `Idempotency-Key` when
 * there is one, so a retry finds the space its first attempt uploaded into; with
 * a new key it would be refused its own audio (see `uploadRecording`). Random
 * otherwise. It is not a secret: nothing is reachable by knowing it.
 */
function newSpaceKey(uid: string, idempotencyKey: string | undefined): SpaceKey {
    const skey = idempotencyKey
        ? createHash('sha256').update(`private-prompt:${uid}:${idempotencyKey}`).digest('hex').slice(0, 32)
        : randomBytes(16).toString('hex');
    return { type: SPACE_NSID.Private, skey };
}

/**
 * Record a private prompt: make its space, upload into it, create the post, then
 * save the row that lets the recipient in. Until that row exists nobody can read
 * any of it, so a failure at any step leaves nothing exposed.
 */
export async function createPrivatePrompt(
    c: Context,
    input: {
        authorUid: string;
        recipient: PrivatePromptRecipient;
        text: string;
        transcribe: boolean;
        recording: RecordingUpload;
        idempotencyKey?: string;
    },
): Promise<{ ok: true; id: string; link: string } | PrivatePromptFailure> {
    const { authorUid, recipient, text, transcribe, recording } = input;
    const space = newSpaceKey(authorUid, input.idempotencyKey);

    const made = await putAntiphonySpace(c, { ...space, readPolicy: 'managing-app', writePolicy: 'managing-app' });
    if (!made.ok) {
        logger.error(
            { requestId: c.get('requestId'), status: made.status },
            '[private-prompts] could not create the space; nothing was uploaded',
        );
        return UNAVAILABLE;
    }

    const uploaded = await uploadRecording(c, authorUid, space, recording);
    if (!uploaded.ok) {
        await deleteSpaceBestEffort(c, space);
        return uploaded;
    }

    const postId = await createPrivatePost(c, authorUid, {
        space,
        text,
        blob: uploaded.blob,
        durationMs: recording.durationMs,
        transcribe,
    });
    if (!postId) return UNAVAILABLE;

    const createdAt = new Date();
    const linkToken = randomBytes(24).toString('base64url');
    try {
        await insertPrivatePrompt({
            postId,
            spaceSkey: space.skey,
            linkToken,
            authorUid,
            recipientDid: recipient.did,
            recipientHandle: recipient.handle,
            transcribe,
            createdAt,
            expiresAt: new Date(createdAt.getTime() + PRIVATE_PROMPT_EXPIRY_DAYS * DAY_MS),
        });
    } catch (err) {
        logger.error({ err, requestId: c.get('requestId'), postId }, '[private-prompts] could not save the prompt');
        const removed = await deletePost(c, postId, authorUid);
        if (!removed.ok) {
            logger.error({ requestId: c.get('requestId'), postId }, '[private-prompts] an unsaved prompt is still on Antiphony');
        }
        return UNAVAILABLE;
    }
    return { ok: true, id: postId, link: linkFor(linkToken) };
}

// ---------------------------------------------------------------------------
// Reply
// ---------------------------------------------------------------------------

const ALREADY_REPLIED: PrivatePromptFailure = {
    ok: false,
    status: 409,
    message: 'You already replied. Delete your reply to record another.',
    code: 'ALREADY_REPLIED',
};

/**
 * Record the recipient's one reply, in the prompt's own space.
 *
 * Two replies sent at once both get as far as Antiphony; the row accepts one,
 * and the other is deleted. The same check catches a prompt taken back while its
 * reply was uploading.
 */
export async function replyToPrivatePrompt(
    c: Context,
    input: { prompt: PrivatePrompt; uid: string; recording: RecordingUpload },
): Promise<{ ok: true; id: string } | PrivatePromptFailure> {
    const { prompt, uid, recording } = input;

    if (prompt.replyPostId) {
        const existing = await getAntiphonyPost(c, prompt.replyPostId, { actingActor: uid, includePrivate: true });
        if (existing.ok || existing.status !== 404) return ALREADY_REPLIED;
        // Deleted, but a failure in between left it on the row.
        await detachPrivatePromptReply(prompt.replyPostId);
    }

    const parent = await getAntiphonyPost(c, prompt.postId, { actingActor: uid, includePrivate: true });
    if (!parent.ok || !parent.data) return UNAVAILABLE;
    const ref: StrongRef = { uri: parent.data.uri, cid: parent.data.cid };

    const space: SpaceKey = { type: SPACE_NSID.Private, skey: prompt.spaceSkey };
    const uploaded = await uploadRecording(c, uid, space, recording);
    if (!uploaded.ok) return uploaded;

    const replyId = await createPrivatePost(c, uid, {
        space,
        text: '',
        blob: uploaded.blob,
        durationMs: recording.durationMs,
        transcribe: prompt.transcribe,
        reply: { root: ref, parent: ref },
    });
    if (!replyId) return UNAVAILABLE;

    let attached: boolean;
    try {
        attached = await attachPrivatePromptReply(prompt.postId, replyId);
    } catch (err) {
        logger.error({ err, requestId: c.get('requestId'), replyId }, '[private-prompts] could not save the reply');
        await deletePost(c, replyId, uid);
        return UNAVAILABLE;
    }
    if (!attached) {
        await deletePost(c, replyId, uid);
        return ALREADY_REPLIED;
    }
    return { ok: true, id: replyId };
}

/**
 * Tell the author they got a reply. Doesn't raise the unread badge: that counts
 * the inbox, and a private reply never appears there. Never throws.
 */
export async function notifyPrivateReply(prompt: PrivatePrompt, replier: ProfileView | null): Promise<void> {
    try {
        const { name } = senderOf(replier);
        await pushToUser(prompt.authorUid, {
            title: `${name} replied to your private prompt`,
            body: 'Open Vox Pop to listen.',
            url: `${(process.env.APP_BASE_URL || 'https://inbox.voxpop.audio').replace(/\/+$/, '')}/`,
            logTag: 'private-prompts',
        });
    } catch (err) {
        logger.warn({ err, postId: prompt.postId }, '[private-prompts] could not notify the author');
    }
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

/** One reply at most hangs off a prompt, so this is one call in practice. */
const MAX_DELETE_CALLS = 5;

/** Delete a post and anything below it. Already gone counts as done. */
async function deletePost(
    c: Context | null,
    postId: string,
    actingActor: string,
): Promise<{ ok: true } | { ok: false; status: number }> {
    for (let call = 0; call < MAX_DELETE_CALLS; call++) {
        const res = await callAntiphonyXrpc(
            c,
            { type: 'procedure', nsid: XRPC_NSID.DeletePost, input: { id: postId, replies: 'delete' } },
            DeletePostResultSchema,
            { actingActor },
        );
        if (!res.ok) return res.status === 404 ? { ok: true } : { ok: false, status: res.status };
        if (res.data.complete) return { ok: true };
    }
    return { ok: false, status: 502 };
}

/** An empty space holds nothing, so one we can't delete is litter and not a leak. */
async function deleteSpaceBestEffort(c: Context | null, space: SpaceKey): Promise<void> {
    const res = await deleteAntiphonySpace(c, space);
    if (!res.ok) logger.warn({ status: res.status, skey: space.skey }, '[private-prompts] left an empty space behind');
}

/**
 * Delete a prompt and its reply for good: on Antiphony, then here. In that order,
 * so a failure leaves a prompt the author still sees and can try again, not a
 * recording nobody can find.
 */
export async function deletePrivatePrompt(
    c: Context | null,
    prompt: PrivatePrompt,
): Promise<{ ok: true } | { ok: false; status: number }> {
    const deleted = await deletePost(c, prompt.postId, prompt.authorUid);
    if (!deleted.ok) return deleted;
    await deletePrivatePromptRow(prompt.postId);
    await deleteSpaceBestEffort(c, { type: SPACE_NSID.Private, skey: prompt.spaceSkey });
    return { ok: true };
}

/** How many expired prompts one hourly run takes on. The rest wait an hour, already unreadable. */
const SWEEP_LIMIT = 100;

/** Delete prompts nobody opened in time. Throws if any could not be deleted, after trying them all. */
export async function deleteExpiredPrivatePrompts(): Promise<number> {
    const expired = await listExpiredPrivatePrompts(SWEEP_LIMIT);
    let deleted = 0;
    for (const prompt of expired) {
        const res = await deletePrivatePrompt(null, prompt);
        if (res.ok) deleted++;
    }
    if (deleted < expired.length) throw new Error(`${expired.length - deleted} expired private prompts were not deleted`);
    return deleted;
}

/**
 * Account erasure: delete every prompt the person sent **or was sent**, replies
 * included. The other person's half goes too. A private prompt exists only
 * between two people, and with one of them gone nobody but its own author could
 * ever hear what is left.
 */
export async function erasePrivatePrompts(
    uid: string,
    did: string | null,
): Promise<{ ok: true; deleted: number } | { ok: false; status: number }> {
    const prompts = await listPrivatePromptsInvolving(uid, did);
    for (const prompt of prompts) {
        const res = await deletePrivatePrompt(null, prompt);
        if (!res.ok) return res;
    }
    return { ok: true, deleted: prompts.length };
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

/** The name to show for an account: never its phone number, whatever it has linked. */
export function senderOf(profile: ProfileView | null): PrivatePromptSender {
    const handle = profile?.bluesky?.handle ?? profile?.handle ?? null;
    return { name: profile?.displayName || (handle ? `@${handle}` : 'Someone'), handle };
}

function toRecording(post: AntiphonyPostView | undefined): PrivateRecording | null {
    if (!post?.embed) return null;
    const { url, durationMs, transcript } = post.embed;
    return {
        id: postIdFromUri(post.uri),
        audioUrl: url,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(transcript ? { transcript: transcript.text } : {}),
        createdAt: new Date(post.record.createdAt).toISOString(),
    };
}

/** Every prompt and reply of `prompts`, by post id, in one batched read. */
async function loadPosts(
    c: Context,
    uid: string,
    prompts: readonly PrivatePrompt[],
): Promise<Map<string, AntiphonyPostView> | null> {
    const ids = prompts.flatMap((p) => (p.replyPostId ? [p.postId, p.replyPostId] : [p.postId]));
    const res = await getAntiphonyPosts(c, ids, { actingActor: uid, includePrivate: true });
    if (!res.ok || !res.data) return null;
    return new Map(res.data.posts.map((post) => [postIdFromUri(post.uri), post]));
}

/** What the author sees. Null when Antiphony didn't answer. */
export async function composeSentPrompts(
    c: Context,
    uid: string,
    prompts: readonly PrivatePrompt[],
): Promise<PrivatePromptSentView[] | null> {
    const posts = await loadPosts(c, uid, prompts);
    if (!posts) return null;
    return prompts.map((prompt) => {
        const post = posts.get(prompt.postId);
        return {
            id: prompt.postId,
            link: linkFor(prompt.linkToken),
            text: post?.record.text ?? '',
            recipient: { did: prompt.recipientDid, handle: prompt.recipientHandle },
            transcribe: prompt.transcribe,
            createdAt: prompt.createdAt.toISOString(),
            expiresAt: prompt.openedAt ? null : prompt.expiresAt.toISOString(),
            openedAt: prompt.openedAt?.toISOString() ?? null,
            playedAt: prompt.playedAt?.toISOString() ?? null,
            recording: toRecording(post),
            reply: prompt.replyPostId ? toRecording(posts.get(prompt.replyPostId)) : null,
        };
    });
}

/** What the recipient sees. Null when Antiphony didn't answer. */
export async function composeReceivedPrompt(
    c: Context,
    uid: string,
    { prompt, author }: LinkedPrompt,
): Promise<PrivatePromptReceivedView | null> {
    const posts = await loadPosts(c, uid, [prompt]);
    if (!posts) return null;
    const post = posts.get(prompt.postId);
    return {
        sender: senderOf(author),
        text: post?.record.text ?? '',
        transcribe: prompt.transcribe,
        createdAt: prompt.createdAt.toISOString(),
        recording: toRecording(post),
        reply: prompt.replyPostId ? toRecording(posts.get(prompt.replyPostId)) : null,
    };
}
