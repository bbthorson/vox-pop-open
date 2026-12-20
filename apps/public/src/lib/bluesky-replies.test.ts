// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    bskyPostUrl,
    clearBlueskyRepliesCache,
    fetchBlueskyReplies,
} from './bluesky-replies';

const POST_URI = 'at://did:plc:creator/app.bsky.feed.post/post1';
const REPLY_URI = 'at://did:plc:creator/app.bsky.feed.post/post2';

function makeReplyNode(overrides: {
    uri: string;
    handle?: string;
    text?: string;
    createdAt?: string;
    labels?: Array<{ val: string }>;
    authorLabels?: Array<{ val: string }>;
    $type?: string;
}) {
    if (overrides.$type && overrides.$type !== 'app.bsky.feed.defs#threadViewPost') {
        return { $type: overrides.$type, uri: overrides.uri };
    }
    return {
        $type: 'app.bsky.feed.defs#threadViewPost',
        post: {
            uri: overrides.uri,
            author: {
                did: `did:plc:${overrides.handle ?? 'user'}`,
                handle: overrides.handle ?? 'user.bsky.social',
                displayName: 'Test User',
                avatar: 'https://cdn.bsky.app/avatar.jpg',
                labels: overrides.authorLabels ?? [],
            },
            record: {
                text: overrides.text ?? 'Nice prompt!',
                createdAt: overrides.createdAt ?? '2026-12-20T12:00:00Z',
            },
            labels: overrides.labels ?? [],
        },
    };
}

beforeEach(() => {
    clearBlueskyRepliesCache();
    vi.restoreAllMocks();
});

describe('fetchBlueskyReplies', () => {
    it('deduplicates replies, skips post 2, threadgate-hidden, labelled, and blocked/not-found nodes', async () => {
        const hiddenUri = 'at://did:plc:troll/app.bsky.feed.post/hidden1';
        const good1 = 'at://did:plc:bob/app.bsky.feed.post/r1';
        const good2 = 'at://did:plc:carol/app.bsky.feed.post/r2';

        vi.stubGlobal(
            'fetch',
            vi.fn(async (input: string | URL) => {
                const uri = new URL(String(input)).searchParams.get('uri');
                if (uri === POST_URI) {
                    return new Response(
                        JSON.stringify({
                            thread: {
                                $type: 'app.bsky.feed.defs#threadViewPost',
                                post: {
                                    uri: POST_URI,
                                    threadgate: { record: { hiddenReplies: [hiddenUri] } },
                                },
                                replies: [
                                    makeReplyNode({ uri: REPLY_URI, handle: 'creator.bsky.social', text: 'Answer it' }),
                                    makeReplyNode({ uri: hiddenUri, text: 'hidden' }),
                                    makeReplyNode({ uri: 'at://did:plc:a/app.bsky.feed.post/l1', labels: [{ val: '!hide' }] }),
                                    makeReplyNode({ uri: 'at://did:plc:b/app.bsky.feed.post/l2', labels: [{ val: 'porn' }] }),
                                    makeReplyNode({ uri: 'at://did:plc:c/app.bsky.feed.post/l3', authorLabels: [{ val: '!takedown' }] }),
                                    makeReplyNode({ uri: 'at://did:plc:d/app.bsky.feed.post/blk', $type: 'app.bsky.feed.defs#blockedPost' }),
                                    makeReplyNode({ uri: 'at://did:plc:e/app.bsky.feed.post/nf', $type: 'app.bsky.feed.defs#notFoundPost' }),
                                    makeReplyNode({ uri: good2, handle: 'carol.bsky.social', text: 'Second', createdAt: '2026-12-20T12:05:00Z' }),
                                ],
                            },
                        }),
                        { status: 200 },
                    );
                }
                return new Response(
                    JSON.stringify({
                        thread: {
                            $type: 'app.bsky.feed.defs#threadViewPost',
                            post: { uri: REPLY_URI },
                            replies: [
                                makeReplyNode({ uri: good2, handle: 'carol.bsky.social', text: 'Duplicate', createdAt: '2026-12-20T12:05:00Z' }),
                                makeReplyNode({ uri: good1, handle: 'bob.bsky.social', text: 'First', createdAt: '2026-12-20T12:01:00Z' }),
                            ],
                        },
                    }),
                    { status: 200 },
                );
            }),
        );

        const replies = await fetchBlueskyReplies(POST_URI, REPLY_URI);
        expect(replies.map((r) => r.uri)).toEqual([good1, good2]);
        expect(replies[0]?.webUrl).toBe(bskyPostUrl('bob.bsky.social', good1));

        // Second call hits the 5-minute cache.
        await fetchBlueskyReplies(POST_URI, REPLY_URI);
        expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
    });

    it('fails open to [] when the AppView request fails', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
        await expect(fetchBlueskyReplies(POST_URI, REPLY_URI)).resolves.toEqual([]);
    });
});
