import type { Context } from 'hono';
import { XRPC_NSID } from 'shared/nsid';
import type { AudioEmbed, ReplyRef } from 'shared/types/audio';
import {
    MAX_REMOTE_POSTS_BATCH,
    DeleteRemotePostResultSchema,
    RemotePostViewSchema,
    RemotePostsViewSchema,
    RemoteThreadPageSchema,
    type DeleteRemotePostResult,
    type RegisterRemotePostRequest,
    type RemotePostView,
    type RemotePostsView,
    type RemoteThreadPage,
} from 'shared/types/remote-posts';
import { getAntiphonyPost, type AntiphonyResult } from './antiphony-client.js';
import type { AntiphonyPostView } from './antiphony-post-view.js';
import { callAntiphonyXrpc, type XrpcResult } from './antiphony-xrpc.js';
import { errorEnvelope } from './error-envelope.js';
import { getOrgPromptOwnership, getOrgRemoteReply } from './ports/bindings.js';

/**
 * Antiphony remote-post XRPC wrappers for Atmosphere Groups Phase 6 M2.
 *
 * Remote posts live on an org's Atmosphere Group host (public repo records for
 * prompts, private space records for replies) and are push-registered with
 * Antiphony so Antiphony handles audio storage, processing, transcription, and
 * signed playback URLs.
 */

export async function registerRemotePost(
    c: Context | null,
    input: RegisterRemotePostRequest,
    opts?: { idempotencyKey?: string },
): Promise<XrpcResult<RemotePostView>> {
    return callAntiphonyXrpc(
        c,
        { type: 'procedure', nsid: XRPC_NSID.RegisterPost, input },
        RemotePostViewSchema,
        opts,
    );
}

export async function getRemotePost(
    c: Context | null,
    uri: string,
): Promise<XrpcResult<RemotePostView>> {
    return callAntiphonyXrpc(
        c,
        { type: 'query', nsid: XRPC_NSID.GetRemotePost, params: { uri } },
        RemotePostViewSchema,
    );
}

/**
 * Fetch several remote posts by URI (`dev.antiphony.audio.getRemotePosts`).
 *
 * Any number of URIs: Antiphony refuses more than `MAX_REMOTE_POSTS_BATCH` (25)
 * in one call, so they are sent that many at a time, the batches in parallel.
 * Any failed batch fails the whole call, as in `getAntiphonyPosts`: the caller
 * prunes its index on what is missing, so a page with holes would delete rows
 * for posts that still exist.
 */
export async function getRemotePosts(
    c: Context | null,
    uris: string[],
): Promise<XrpcResult<RemotePostsView>> {
    const wanted = [...new Set(uris)];
    const batches: string[][] = [];
    for (let i = 0; i < wanted.length; i += MAX_REMOTE_POSTS_BATCH) {
        batches.push(wanted.slice(i, i + MAX_REMOTE_POSTS_BATCH));
    }
    const pages = await Promise.all(
        batches.map((batch) =>
            callAntiphonyXrpc(
                c,
                { type: 'query', nsid: XRPC_NSID.GetRemotePosts, params: { uris: batch } },
                RemotePostsViewSchema,
            ),
        ),
    );
    const posts: RemotePostsView['posts'] = [];
    for (const page of pages) {
        if (!page.ok) return page;
        posts.push(...page.data.posts);
    }
    return { ok: true, status: 200, data: { posts } };
}

export async function getRemoteThread(
    c: Context | null,
    params: { root: string; limit?: number; cursor?: string },
): Promise<XrpcResult<RemoteThreadPage>> {
    return callAntiphonyXrpc(
        c,
        {
            type: 'query',
            nsid: XRPC_NSID.GetRemoteThread,
            params: {
                root: params.root,
                limit: params.limit,
                cursor: params.cursor,
            },
        },
        RemoteThreadPageSchema,
    );
}

export async function unregisterRemotePost(
    c: Context | null,
    uri: string,
): Promise<XrpcResult<DeleteRemotePostResult>> {
    return callAntiphonyXrpc(
        c,
        { type: 'procedure', nsid: XRPC_NSID.UnregisterPost, input: { uri } },
        DeleteRemotePostResultSchema,
    );
}

export function buildRemoteAudioPostRecord(input: {
    text: string;
    title?: string;
    embed?: AudioEmbed;
    reply?: ReplyRef;
    langs?: string[];
    selfLabels?: string[];
    createdAt?: string;
}): Record<string, unknown> {
    return {
        $type: 'dev.antiphony.audio.post',
        text: input.text,
        ...(input.title ? { title: input.title } : {}),
        ...(input.embed ? { embed: input.embed } : {}),
        ...(input.reply ? { reply: input.reply } : {}),
        ...(input.langs && input.langs.length > 0 ? { langs: input.langs } : {}),
        ...(input.selfLabels && input.selfLabels.length > 0
            ? {
                  labels: {
                      $type: 'com.atproto.label.defs#selfLabels',
                      values: input.selfLabels.map((val) => ({ val })),
                  },
              }
            : {}),
        createdAt: input.createdAt ?? new Date().toISOString(),
    };
}

/**
 * Convert an Antiphony `RemotePostView` plus Vox Pop's Postgres attribution
 * into the `AntiphonyPostView` shape expected by existing read composition,
 * reply access gating, and public views.
 */
export function remotePostViewToAntiphonyPostView(
    view: RemotePostView,
    attribution: {
        authorId: string;
        authorDid?: string;
        viewerUid?: string | null;
        canReply?: boolean;
    },
): AntiphonyPostView {
    const createdAt =
        view.record.createdAt instanceof Date
            ? view.record.createdAt
            : new Date(view.record.createdAt);

    const isAuthor = Boolean(attribution.viewerUid && attribution.viewerUid === attribution.authorId);
    const authorDid = attribution.authorDid ?? view.authorDid;

    const embed = view.embed
        ? {
              $type: view.embed.$type,
              url: view.embed.url,
              ...(view.embed.durationMs !== undefined ? { durationMs: view.embed.durationMs } : {}),
              ...(view.embed.alt !== undefined ? { alt: view.embed.alt } : {}),
              ...(view.embed.waveform !== undefined ? { waveform: view.embed.waveform } : {}),
              ...(view.embed.transcript !== undefined ? { transcript: view.embed.transcript } : {}),
              ...(view.embed.processing !== undefined ? { processing: view.embed.processing } : {}),
          }
        : undefined;

    return {
        uri: view.uri,
        cid: view.cid,
        kind: view.kind,
        authorId: attribution.authorId,
        ...(authorDid ? { authorDid } : {}),
        record: {
            text: view.record.text,
            ...(view.record.title !== undefined ? { title: view.record.title } : {}),
            ...(view.record.reply !== undefined ? { reply: view.record.reply } : {}),
            ...(view.record.langs !== undefined ? { langs: view.record.langs } : {}),
            ...(view.record.selfLabels !== undefined ? { selfLabels: view.record.selfLabels } : {}),
            createdAt,
        },
        ...(embed ? { embed } : {}),
        viewer: {
            isAuthor,
            canReply: attribution.canReply ?? view.kind === 'prompt',
        },
    };
}

function remoteErrorToAntiphonyResult<T>(
    c: Context | null,
    res: Exclude<XrpcResult<unknown>, { ok: true }>,
): AntiphonyResult<T> {
    const status = res.kind === 'invalid' ? 502 : res.status || 502;
    const message = res.kind === 'xrpc' ? res.message : 'Antiphony upstream error';
    const errorBody = c ? errorEnvelope(c, message) : { success: false as const, error: { message }, requestId: '' };
    return { ok: false, status, errorBody };
}

/**
 * Remote-aware post lookup by postId (rkey).
 *
 * Checks `org_prompts` (group-hosted public prompts) and `org_remote_replies`
 * (group-hosted private replies) first, fetching via `getRemotePost` and
 * adapting with Postgres attribution when found. Falls back to hosted
 * `getAntiphonyPost` for all other posts.
 */
export async function getPostById(
    c: Context | null,
    postId: string,
    opts?: { actingActor?: string },
): Promise<AntiphonyResult<AntiphonyPostView>> {
    const ownership = await getOrgPromptOwnership(postId);
    if (ownership?.remoteUri) {
        const res = await getRemotePost(c, ownership.remoteUri);
        if (!res.ok) return remoteErrorToAntiphonyResult(c, res);
        return {
            ok: true,
            status: 200,
            data: remotePostViewToAntiphonyPostView(res.data, {
                authorId: ownership.authorUid,
                viewerUid: opts?.actingActor,
            }),
        };
    }

    const remoteReply = await getOrgRemoteReply(postId);
    if (remoteReply) {
        const res = await getRemotePost(c, remoteReply.remoteUri);
        if (!res.ok) return remoteErrorToAntiphonyResult(c, res);
        return {
            ok: true,
            status: 200,
            data: remotePostViewToAntiphonyPostView(res.data, {
                authorId: remoteReply.authorUid,
                authorDid: remoteReply.authorDid,
                viewerUid: opts?.actingActor,
                canReply: false,
            }),
        };
    }

    return opts ? getAntiphonyPost(c, postId, opts) : getAntiphonyPost(c, postId);
}
