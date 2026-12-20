import { NextRequest } from 'next/server';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { bskyPostWebUrl } from '@/lib/atproto/posting-scope';
import { fetchViewerPrompt, requireViewerWithDid } from '@/lib/atproto/posting-server';

export const dynamic = 'force-dynamic';

const APPVIEW_BASE = 'https://public.api.bsky.app';
const CACHE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 3_000;

interface EngagementCounts {
    likeCount: number;
    repostCount: number;
    quoteCount: number;
    replyCount: number;
    webUrl: string;
}

const cache = new Map<string, { expiresAt: number; data: EngagementCounts }>();

async function fetchPostCounts(uri: string): Promise<{
    likeCount: number;
    repostCount: number;
    quoteCount: number;
    replyCount: number;
}> {
    const url = new URL('/xrpc/app.bsky.feed.getPostThread', APPVIEW_BASE);
    url.searchParams.set('uri', uri);
    url.searchParams.set('depth', '0');

    const res = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return { likeCount: 0, repostCount: 0, quoteCount: 0, replyCount: 0 };

    const json = (await res.json().catch(() => null)) as {
        thread?: {
            post?: {
                likeCount?: number;
                repostCount?: number;
                quoteCount?: number;
                replyCount?: number;
            };
        };
    } | null;
    const post = json?.thread?.post;
    return {
        likeCount: typeof post?.likeCount === 'number' ? post.likeCount : 0,
        repostCount: typeof post?.repostCount === 'number' ? post.repostCount : 0,
        quoteCount: typeof post?.quoteCount === 'number' ? post.quoteCount : 0,
        replyCount: typeof post?.replyCount === 'number' ? post.replyCount : 0,
    };
}

/**
 * GET /api/v1/atproto/posting/prompts/[promptId]/engagement
 *
 * P3 of `specs/future/bluesky-posting.md`: advisory Bluesky engagement counts
 * (likes, reposts, quotes, replies) from Bluesky's public AppView, cached for
 * 5 minutes per prompt.
 */
export async function GET(
    req: NextRequest,
    context: { params: Promise<{ promptId: string }> },
) {
    const viewer = await requireViewerWithDid(req);
    if (!viewer) return jsonError('Not authenticated', 401);

    const { promptId } = await context.params;
    const promptLookup = await fetchViewerPrompt(promptId, viewer.accessToken);
    if (!promptLookup.ok) {
        return jsonError(
            promptLookup.status === 404 ? 'Prompt not found' : 'Could not load prompt',
            promptLookup.status,
        );
    }
    const { prompt } = promptLookup;
    const isAuthor = prompt.viewer?.isAuthor === true || prompt.authorId === viewer.uid;
    if (!isAuthor) return jsonError('Forbidden', 403);
    if (!prompt.blueskyPost) return jsonData(null);

    const { postUri, replyUri, did } = prompt.blueskyPost;
    const cacheKey = `${postUri}|${replyUri}`;
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
        return jsonData(cached.data);
    }

    try {
        const [first, second] = await Promise.all([
            fetchPostCounts(postUri),
            fetchPostCounts(replyUri),
        ]);
        const data: EngagementCounts = {
            likeCount: first.likeCount + second.likeCount,
            repostCount: first.repostCount + second.repostCount,
            quoteCount: first.quoteCount + second.quoteCount,
            // Subtract post 2 itself from post 1's reply count so the creator's
            // own link-card reply isn't counted as audience engagement.
            replyCount: Math.max(0, first.replyCount - 1) + second.replyCount,
            webUrl: bskyPostWebUrl(viewer.handle || did, postUri),
        };
        cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, data });
        return jsonData(data);
    } catch {
        return jsonData(null);
    }
}
