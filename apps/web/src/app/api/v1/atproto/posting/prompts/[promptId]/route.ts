import { NextRequest } from 'next/server';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { verifyOrigin } from '@vox-pop/bff-client/security';
import logger from '@vox-pop/bff-client/logger';
import { canonicalRequest, getAtprotoAuth } from '@/lib/atproto/auth';
import {
    MAX_POST_GRAPHEMES,
    MAX_POST_VIDEO_BYTES,
    bskyPostWebUrl,
    buildLinkFacet,
    graphemeLength,
    parseAtUri,
} from '@/lib/atproto/posting-scope';
import {
    apiBase,
    callPdsXrpc,
    fetchViewerPrompt,
    requireViewerWithDid,
    type PdsXrpcError,
} from '@/lib/atproto/posting-server';

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ promptId: string }> };

const BFF_TIMEOUT_MS = 10_000;

/**
 * POST /api/v1/atproto/posting/prompts/[promptId]
 *
 * Uploads a rendered audiogram mp4 (+ optional WebVTT captions) directly to
 * the creator's PDS via their kept OAuth session, publishes the two-post
 * Bluesky thread (`specs/future/bluesky-posting.md` § 2.3), and records the
 * resulting AT-URIs/CIDs on the BFF.
 */
export async function POST(req: NextRequest, context: RouteContext) {
    const csrfResult = verifyOrigin(req);
    if (csrfResult) return csrfResult;

    const rateLimitResult = await rateLimit(req, RATE_LIMITS.hourly);
    if (rateLimitResult) return rateLimitResult;

    const viewer = await requireViewerWithDid(req);
    if (!viewer) return jsonError('Not authenticated', 401);
    if (!viewer.did) return jsonError('Link an AT Protocol account first.', 400);

    const { promptId } = await context.params;
    if (!promptId) return jsonError('Missing promptId', 400);

    let form: FormData;
    try {
        form = await req.formData();
    } catch {
        return jsonError('Expected multipart/form-data body', 400);
    }

    const videoEntry = form.get('video');
    if (!(videoEntry instanceof File) || videoEntry.size === 0) {
        return jsonError('Missing video file', 400);
    }
    if (videoEntry.size > MAX_POST_VIDEO_BYTES) {
        return jsonError('Video file exceeds the 25 MB limit', 413);
    }

    const text = String(form.get('text') ?? '').trim();
    if (!text) return jsonError('Post text is required', 400);
    if (graphemeLength(text) > MAX_POST_GRAPHEMES) {
        return jsonError(`Post text must be ${MAX_POST_GRAPHEMES} characters or fewer`, 400);
    }

    const link = String(form.get('link') ?? '').trim();
    if (!link) return jsonError('Prompt link is required', 400);
    try {
        const parsedLink = new URL(link);
        if (parsedLink.protocol !== 'https:' && parsedLink.protocol !== 'http:') {
            return jsonError('Prompt link must be an http(s) URL', 400);
        }
    } catch {
        return jsonError('Prompt link must be a valid URL', 400);
    }

    const title = String(form.get('title') ?? '').trim() || 'Voice prompt';
    const alt = String(form.get('alt') ?? '').trim();
    const captionsRaw = form.get('captions');
    const captions = typeof captionsRaw === 'string' && captionsRaw.trim().length > 0 ? captionsRaw : null;

    const width = Number(form.get('width') ?? 720);
    const height = Number(form.get('height') ?? 720);
    const aspectRatio =
        Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
            ? { width: Math.round(width), height: Math.round(height) }
            : { width: 720, height: 720 };

    // Verify ownership, non-org, and not-already-posted via BFF.
    const promptLookup = await fetchViewerPrompt(promptId, viewer.accessToken);
    if (!promptLookup.ok) {
        return jsonError(
            promptLookup.status === 404 ? 'Prompt not found' : 'Could not verify prompt',
            promptLookup.status,
        );
    }
    const { prompt } = promptLookup;
    const isAuthor = prompt.viewer?.isAuthor === true || prompt.authorId === viewer.uid;
    if (!isAuthor) return jsonError('You can only post your own prompts to the Atmosphere', 403);
    if (prompt.organization) {
        return jsonError('Organization prompts cannot be posted from a personal account', 403);
    }
    if (prompt.blueskyPost) {
        return jsonError(
            'This prompt is already posted. Remove it first to post again.',
            409,
            'ALREADY_POSTED',
        );
    }

    // Restore kept OAuth session for this creator's DID.
    const origin = new URL(canonicalRequest(req).url).origin;
    const session = await getAtprotoAuth().restore(viewer.did, { origin }).catch(() => null);
    if (!session) {
        return jsonError(
            'Connect Atmosphere posting before publishing.',
            401,
            'POSTING_NOT_CONNECTED',
        );
    }

    try {
        const videoBytes = new Uint8Array(await videoEntry.arrayBuffer());
        const { blob: videoBlob } = await callPdsXrpc<{ blob: unknown }>(
            session,
            'com.atproto.repo.uploadBlob',
            { body: videoBytes, contentType: 'video/mp4' },
        );

        const captionEntries: Array<{ lang: string; file: unknown }> = [];
        if (captions) {
            const vttBytes = new TextEncoder().encode(captions);
            const { blob: vttBlob } = await callPdsXrpc<{ blob: unknown }>(
                session,
                'com.atproto.repo.uploadBlob',
                { body: vttBytes, contentType: 'text/vtt' },
            );
            captionEntries.push({ lang: 'en', file: vttBlob });
        }

        const facet = buildLinkFacet(text, link);
        const now = new Date().toISOString();

        const first = await callPdsXrpc<{ uri: string; cid: string }>(
            session,
            'com.atproto.repo.createRecord',
            {
                json: {
                    repo: session.did,
                    collection: 'app.bsky.feed.post',
                    record: {
                        $type: 'app.bsky.feed.post',
                        text,
                        ...(facet ? { facets: [facet] } : {}),
                        langs: ['en'],
                        createdAt: now,
                        embed: {
                            $type: 'app.bsky.embed.video',
                            video: videoBlob,
                            ...(captionEntries.length ? { captions: captionEntries } : {}),
                            ...(alt ? { alt } : {}),
                            aspectRatio,
                        },
                    },
                },
            },
        );

        const ref = { uri: first.uri, cid: first.cid };
        const second = await callPdsXrpc<{ uri: string; cid: string }>(
            session,
            'com.atproto.repo.createRecord',
            {
                json: {
                    repo: session.did,
                    collection: 'app.bsky.feed.post',
                    record: {
                        $type: 'app.bsky.feed.post',
                        text: 'Answer it on Vox Pop:',
                        langs: ['en'],
                        createdAt: new Date().toISOString(),
                        reply: { root: ref, parent: ref },
                        embed: {
                            $type: 'app.bsky.embed.external',
                            external: {
                                uri: link,
                                title,
                                description: 'Reply with your voice.',
                            },
                        },
                    },
                },
            },
        );

        const payload = {
            postUri: first.uri,
            postCid: first.cid,
            replyUri: second.uri,
            replyCid: second.cid,
            did: session.did,
            postedAt: now,
        };

        const saveRes = await fetch(
            `${apiBase()}/api/v1/prompts/${encodeURIComponent(promptId)}/bluesky-post`,
            {
                method: 'PUT',
                headers: {
                    Authorization: `Bearer ${viewer.accessToken}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(BFF_TIMEOUT_MS),
            },
        );

        if (!saveRes.ok) {
            logger.error(
                { status: saveRes.status, promptId, postUri: first.uri },
                '[AT Proto] failed to save posted Bluesky URIs to BFF',
            );
            return jsonError('Posted to Bluesky, but failed to save the link in Vox Pop.', 502);
        }

        return jsonData({
            ...payload,
            showReplies: true,
            webUrl: bskyPostWebUrl(viewer.handle || session.did, first.uri),
        });
    } catch (err) {
        const status = (err as Partial<PdsXrpcError>)?.status ?? 502;
        logger.error({ err, promptId, did: viewer.did }, '[AT Proto] failed to post prompt');
        return jsonError('Could not publish to the Atmosphere. Please try again.', status >= 400 && status < 600 ? 502 : 502);
    }
}

/**
 * DELETE /api/v1/atproto/posting/prompts/[promptId]
 *
 * Deletes both posts from the creator's PDS (tolerating already-deleted posts)
 * and clears the stored references on the BFF.
 */
export async function DELETE(req: NextRequest, context: RouteContext) {
    const csrfResult = verifyOrigin(req);
    if (csrfResult) return csrfResult;

    const rateLimitResult = await rateLimit(req, RATE_LIMITS.write);
    if (rateLimitResult) return rateLimitResult;

    const viewer = await requireViewerWithDid(req);
    if (!viewer) return jsonError('Not authenticated', 401);
    if (!viewer.did) return jsonError('Link an AT Protocol account first.', 400);

    const { promptId } = await context.params;
    if (!promptId) return jsonError('Missing promptId', 400);

    const promptLookup = await fetchViewerPrompt(promptId, viewer.accessToken);
    if (!promptLookup.ok) {
        return jsonError(
            promptLookup.status === 404 ? 'Prompt not found' : 'Could not verify prompt',
            promptLookup.status,
        );
    }
    const { prompt } = promptLookup;
    const isAuthor = prompt.viewer?.isAuthor === true || prompt.authorId === viewer.uid;
    if (!isAuthor) return jsonError('You can only remove your own prompts from the Atmosphere', 403);
    if (!prompt.blueskyPost) {
        return jsonData({ removed: true });
    }

    const origin = new URL(canonicalRequest(req).url).origin;
    const session = await getAtprotoAuth().restore(viewer.did, { origin }).catch(() => null);
    if (!session) {
        return jsonError(
            'Reconnect Atmosphere posting to remove the posts.',
            401,
            'POSTING_NOT_CONNECTED',
        );
    }

    const uris = [prompt.blueskyPost.replyUri, prompt.blueskyPost.postUri];
    for (const uri of uris) {
        const parsed = parseAtUri(uri);
        if (!parsed) continue;
        try {
            await callPdsXrpc(session, 'com.atproto.repo.deleteRecord', {
                json: parsed,
            });
        } catch (err) {
            const status = (err as Partial<PdsXrpcError>)?.status;
            // Already deleted or missing record is fine.
            if (status !== 400 && status !== 404) {
                logger.error({ err, uri, promptId }, '[AT Proto] deleteRecord failed');
                return jsonError('Could not remove the post from the Atmosphere.', 502);
            }
        }
    }

    const clearRes = await fetch(
        `${apiBase()}/api/v1/prompts/${encodeURIComponent(promptId)}/bluesky-post`,
        {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${viewer.accessToken}` },
            signal: AbortSignal.timeout(BFF_TIMEOUT_MS),
        },
    );
    if (!clearRes.ok) {
        logger.error({ status: clearRes.status, promptId }, '[AT Proto] failed to clear Bluesky URIs');
        return jsonError('Removed from Bluesky, but failed to update Vox Pop.', 502);
    }

    return jsonData({ removed: true });
}
