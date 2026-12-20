/**
 * Server-side Bluesky reply loader for the public prompt page
 * (`specs/future/bluesky-posting.md` § 3).
 *
 * Reads `app.bsky.feed.getPostThread` (depth 1) from Bluesky's public AppView,
 * caches for 5 minutes per prompt, honours threadgate `hiddenReplies`, drops
 * blocked/not-found entries and replies labelled `!hide`, `!takedown`, or
 * adult-content, and fails open to `[]` so the prompt page always renders.
 */

const APPVIEW_BASE = 'https://public.api.bsky.app';
const CACHE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 3_000;

const BLOCKED_LABELS = new Set([
    '!hide',
    '!takedown',
    'porn',
    'sexual',
    'nudity',
    'graphic-media',
    'nsfw',
]);

export interface BlueskyReplyItem {
    uri: string;
    webUrl: string;
    authorDid: string;
    authorHandle: string;
    authorDisplayName: string | null;
    authorAvatar: string | null;
    text: string;
    createdAt: string;
}

interface RawLabel {
    val?: unknown;
}

interface RawPostView {
    uri?: unknown;
    author?: {
        did?: unknown;
        handle?: unknown;
        displayName?: unknown;
        avatar?: unknown;
        labels?: RawLabel[];
    };
    record?: {
        text?: unknown;
        createdAt?: unknown;
    };
    labels?: RawLabel[];
    threadgate?: {
        record?: {
            hiddenReplies?: unknown;
        };
    };
}

interface RawThreadNode {
    $type?: unknown;
    post?: RawPostView;
    replies?: RawThreadNode[];
}

const replyCache = new Map<string, { expiresAt: number; replies: BlueskyReplyItem[] }>();

/** Exposed for unit tests. */
export function clearBlueskyRepliesCache(): void {
    replyCache.clear();
}

export function bskyPostUrl(handleOrDid: string, atUri: string): string {
    const rkey = atUri.split('/').pop() ?? '';
    return `https://bsky.app/profile/${encodeURIComponent(handleOrDid)}/post/${encodeURIComponent(rkey)}`;
}

function hasBlockedLabel(labels: RawLabel[] | undefined): boolean {
    if (!Array.isArray(labels)) return false;
    return labels.some(
        (label) => typeof label?.val === 'string' && BLOCKED_LABELS.has(label.val.toLowerCase()),
    );
}

function extractRepliesFromThread(
    thread: RawThreadNode | undefined,
    excludeUris: Set<string>,
): BlueskyReplyItem[] {
    if (!thread || thread.$type !== 'app.bsky.feed.defs#threadViewPost') return [];
    const hiddenRaw = thread.post?.threadgate?.record?.hiddenReplies;
    const hiddenReplies = new Set<string>(
        Array.isArray(hiddenRaw)
            ? hiddenRaw.filter((u): u is string => typeof u === 'string')
            : [],
    );

    const out: BlueskyReplyItem[] = [];
    for (const node of thread.replies ?? []) {
        if (node?.$type !== 'app.bsky.feed.defs#threadViewPost') continue;
        const post = node.post;
        if (!post || typeof post.uri !== 'string') continue;
        if (excludeUris.has(post.uri) || hiddenReplies.has(post.uri)) continue;
        if (hasBlockedLabel(post.labels) || hasBlockedLabel(post.author?.labels)) continue;

        const authorDid = typeof post.author?.did === 'string' ? post.author.did : '';
        const authorHandle = typeof post.author?.handle === 'string' ? post.author.handle : authorDid;
        if (!authorDid && !authorHandle) continue;

        const text = typeof post.record?.text === 'string' ? post.record.text : '';
        const createdAt = typeof post.record?.createdAt === 'string' ? post.record.createdAt : '';

        out.push({
            uri: post.uri,
            webUrl: bskyPostUrl(authorHandle || authorDid, post.uri),
            authorDid,
            authorHandle,
            authorDisplayName:
                typeof post.author?.displayName === 'string' && post.author.displayName.trim()
                    ? post.author.displayName
                    : null,
            authorAvatar:
                typeof post.author?.avatar === 'string' && post.author.avatar.startsWith('https://')
                    ? post.author.avatar
                    : null,
            text,
            createdAt,
        });
    }
    return out;
}

async function fetchOneThread(uri: string): Promise<RawThreadNode | undefined> {
    const url = new URL('/xrpc/app.bsky.feed.getPostThread', APPVIEW_BASE);
    url.searchParams.set('uri', uri);
    url.searchParams.set('depth', '1');

    const res = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return undefined;
    const json = (await res.json().catch(() => null)) as { thread?: RawThreadNode } | null;
    return json?.thread;
}

/**
 * Fetch moderated text replies to the creator's two-post Bluesky thread.
 * Always resolves (never throws) so the public prompt page stays resilient.
 */
export async function fetchBlueskyReplies(
    postUri: string,
    replyUri: string,
): Promise<BlueskyReplyItem[]> {
    const cacheKey = `${postUri}|${replyUri}`;
    const cached = replyCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
        return cached.replies;
    }

    try {
        const excludeUris = new Set([postUri, replyUri]);
        const [firstThread, secondThread] = await Promise.all([
            fetchOneThread(postUri).catch(() => undefined),
            fetchOneThread(replyUri).catch(() => undefined),
        ]);

        const seen = new Set<string>();
        const combined: BlueskyReplyItem[] = [];
        for (const item of [
            ...extractRepliesFromThread(firstThread, excludeUris),
            ...extractRepliesFromThread(secondThread, excludeUris),
        ]) {
            if (seen.has(item.uri)) continue;
            seen.add(item.uri);
            combined.push(item);
        }

        combined.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        replyCache.set(cacheKey, {
            expiresAt: Date.now() + CACHE_TTL_MS,
            replies: combined,
        });
        return combined;
    } catch {
        return [];
    }
}
