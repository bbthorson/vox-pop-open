import type { Context } from 'hono';
import { SPACE_NSID } from 'shared/nsid';
import type { PutSpaceRequest, SpaceKey } from 'shared/types/spaces';
import { DeleteSpaceResultSchema } from 'shared/types/deletion';
import { callAntiphonyJson } from './antiphony-client.js';
import { postIdFromUri, type AntiphonyPostView } from './antiphony-post-view.js';
import { logger } from './logger.js';

/**
 * Per-prompt reply spaces (`specs/organizations.md` § 5, phase 5).
 *
 * Every prompt stays flat and public. Its replies live in a space of their own
 * on Antiphony, keyed by the prompt's rkey:
 *
 *     prompt:       at://{authority}/dev.antiphony.audio.post/{promptRkey}
 *     reply space:  at:space/{authority}/audio.voxpop.space.replies/{promptRkey}
 *
 * One space per prompt, never per org or per creator, so nothing that can
 * change later is sealed into a reply's URI. Both policies are `managing-app`:
 * Antiphony defers every access decision to Vox Pop. Today that means only the
 * BFF reads replies (as the tenant, which needs no callback); who on a team may
 * hear them is a later phase.
 *
 * What a reply space changes, concretely: the reply's audio is stored privately
 * and plays only from signed URLs that expire within the hour, and public
 * viewers of the thread on Antiphony see the prompt and no replies.
 *
 * **Fail-closed.** Antiphony locks a blob's visibility on its first upload, so
 * falling back to flat/public when the space cannot be ensured would permanently
 * expose a private listener reply and its audio on Antiphony's public surface.
 * Callers MUST treat a `null` result from `ensureReplySpace` /
 * `replySpaceForParent` as a retryable upstream error (502/503) rather than
 * downgrading to a flat upload or flat post.
 */

/** The reply space for the prompt with this rkey (its post id). */
export function replySpaceKey(promptRkey: string): SpaceKey {
    return { type: SPACE_NSID.Replies, skey: promptRkey };
}

/**
 * The thread-root prompt's post id for a reply to `parentView`: the parent
 * itself when it is the prompt, else the root its own `reply` names.
 * Null when a reply view carries no root, which Antiphony never serves.
 */
export function rootPromptIdOf(parentView: AntiphonyPostView): string | null {
    if (parentView.kind === 'prompt') return postIdFromUri(parentView.uri);
    const rootUri = parentView.record.reply?.root.uri;
    return rootUri ? postIdFromUri(rootUri) : null;
}

/**
 * Spaces this isolate has already created or confirmed. `PUT` is idempotent,
 * so this only saves a round trip per reply: a cold isolate re-confirms, which
 * is also how a prompt created before this change gets its space (lazily, on
 * its first reply). Bounded so a long-lived isolate can't grow it forever.
 */
const ensured = new Set<string>();
const ENSURED_CAP = 5_000;

/** Test hook: forget which spaces this isolate has confirmed. */
export function resetEnsuredReplySpaces(): void {
    ensured.clear();
}

/**
 * Create the prompt's reply space on Antiphony, or confirm it exists:
 * `PUT /api/v1/spaces/audio.voxpop.space.replies/{promptRkey}` with both
 * policies `managing-app`. Idempotent; the authority is the calling tenant's
 * DID, which Antiphony takes from the service token.
 *
 * Returns the space on success, null when it could not be had (logged). See
 * the module doc for why callers treat null as "reply flat".
 *
 * `PUT` replaces the space's whole configuration, so anything else set on a
 * reply space later must be sent here too, or this call clears it. Antiphony
 * stores the policies and never enforces or calls them: who may hear a reply
 * is decided in the BFF before a playback URL is handed out
 * (`specs/organizations.md` § 8).
 */
export async function ensureReplySpace(c: Context | null, promptRkey: string): Promise<SpaceKey | null> {
    const space = replySpaceKey(promptRkey);
    const key = `${space.type}/${space.skey}`;
    if (ensured.has(key)) return space;

    const body: PutSpaceRequest = { readPolicy: 'managing-app', writePolicy: 'managing-app' };
    const result = await callAntiphonyJson<unknown>(
        c,
        'PUT',
        `/api/v1/spaces/${encodeURIComponent(space.type)}/${encodeURIComponent(space.skey)}`,
        { body },
    );
    if (!result.ok) {
        logger.error(
            { status: result.status, promptRkey, requestId: c?.get('requestId'), error: result.errorBody?.error },
            '[reply-space] could not create the reply space; replies to this prompt stay flat',
        );
        return null;
    }

    if (ensured.size >= ENSURED_CAP) ensured.clear();
    ensured.add(key);
    return space;
}

/**
 * The reply space a reply to `parentPostId` belongs in, created if it doesn't
 * exist yet. For the upload routes, which must store reply audio in the space
 * before the reply exists (Antiphony fixes a blob's visibility at its first
 * upload). Reads the parent to find the thread's root prompt.
 *
 * Null when the parent can't be read or the space can't be had: the upload
 * then goes ahead flat, and `createReplyOrchestrated` places the reply to match.
 */
export async function replySpaceForParent(
    c: Context,
    parentPostId: string,
    actingActor: string,
): Promise<SpaceKey | null> {
    const parent = await callAntiphonyJson<AntiphonyPostView>(
        c,
        'GET',
        `/api/v1/posts/${encodeURIComponent(parentPostId)}`,
        { actingActor },
    );
    if (!parent.ok || !parent.data) {
        logger.warn(
            { status: parent.status, parentPostId, requestId: c.get('requestId') },
            '[reply-space] parent unreadable at upload; storing the audio flat',
        );
        return null;
    }
    const rootId = rootPromptIdOf(parent.data);
    return rootId ? ensureReplySpace(c, rootId) : null;
}

/**
 * The optional `parentPostId` form field on the upload routes: the post the
 * uploaded audio will reply to. Absent (a prompt's audio, or a client from
 * before reply spaces) → `{ ok: true, value: undefined }`; malformed → not ok.
 * Shaped like a post id: an rkey never contains a slash.
 */
export function readParentPostIdField(formData: FormData): { ok: true; value: string | undefined } | { ok: false } {
    const raw = formData.get('parentPostId');
    if (raw === null) return { ok: true, value: undefined };
    if (typeof raw !== 'string' || !/^[^/\s]{1,128}$/.test(raw)) return { ok: false };
    return { ok: true, value: raw };
}

export type ReplySpaceDeletion =
    | { ok: true; outcome: 'deleted' | 'absent' | 'not-empty' }
    | { ok: false; status: number };

/**
 * Delete an erased prompt's reply space:
 * `DELETE /api/v1/spaces/audio.voxpop.space.replies/{promptRkey}` (contract
 * 0.10.0). Antiphony deletes only an empty space, so:
 *
 * - `deleted` / `absent` (`{ deleted: true | false }`): done either way;
 * - `not-empty` (`409 SPACE_NOT_EMPTY`): a listener's kept reply is still in
 *   it (decision 2), so the space stays, closed in practice because its root
 *   is gone. Also done.
 *
 * Anything else is a failure the erasure job retries.
 */
export async function deleteReplySpace(c: Context | null, promptRkey: string): Promise<ReplySpaceDeletion> {
    const space = replySpaceKey(promptRkey);
    const result = await callAntiphonyJson<unknown>(
        c,
        'DELETE',
        `/api/v1/spaces/${encodeURIComponent(space.type)}/${encodeURIComponent(space.skey)}`,
    );
    // This isolate must not keep vouching for a space that is gone.
    ensured.delete(`${space.type}/${space.skey}`);

    if (result.status === 409 && result.errorBody?.error.code === 'SPACE_NOT_EMPTY') {
        return { ok: true, outcome: 'not-empty' };
    }
    const parsed = result.ok ? DeleteSpaceResultSchema.safeParse(result.data) : null;
    if (!parsed?.success) return { ok: false, status: result.ok ? 502 : result.status };
    return { ok: true, outcome: parsed.data.deleted ? 'deleted' : 'absent' };
}
