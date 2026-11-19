import { engagementState, summarizeReach } from '@vox-pop/shared/types/prompt-performance';
import { describe, expect, it } from 'vitest';
import {
    PromptListSchema,
    PromptWireSchema,
    TranscribeResponseSchema,
    captionsState,
    findLivePrompt,
    toPromptItem,
    toPromptItems,
    type PromptItem,
} from './prompt-wire';

function wireFixture(overrides: Record<string, unknown> = {}) {
    return {
        uri: 'at://did:plc:owner/dev.antiphony.audio.post/prompt-1',
        cid: 'bafy-prompt-1',
        authorId: 'owner-uid',
        record: {
            text: 'What did you think of the finale?',
            createdAt: '2026-08-01T09:00:00.000Z',
        },
        embed: { url: 'https://cdn.example/p.m4a', durationMs: 8000 },
        replyCount: 3,
        status: 'live',
        ...overrides,
    };
}

/** Minimal item builder for the pure `findLivePrompt` selection logic. */
function item(over: Partial<PromptItem> = {}): PromptItem {
    return {
        id: 'p',
        uri: 'at://x/y/p',
        title: 'p',
        audioUrl: null,
        durationMs: null,
        replyCount: 0,
        status: 'live',
        createdAt: 0,
        lastReplyAt: null,
        transcriptStatus: null,
        ...over,
    };
}

describe('PromptWireSchema', () => {
    it('accepts the composed prompt summary shape', () => {
        expect(PromptWireSchema.parse(wireFixture())).toMatchObject({ authorId: 'owner-uid' });
    });

    it('defaults replyCount and status when omitted', () => {
        const parsed = PromptWireSchema.parse(
            wireFixture({ replyCount: undefined, status: undefined }),
        );
        expect(parsed.replyCount).toBe(0);
        expect(parsed.status).toBe('live');
    });

    it('accepts a null lastReplyAt', () => {
        expect(PromptWireSchema.parse(wireFixture({ lastReplyAt: null })).lastReplyAt).toBeNull();
    });
});

describe('toPromptItem analytics', () => {
    it('carries reach and the engagement rollup in the shape the shared helpers read', () => {
        const p = toPromptItem(
            PromptWireSchema.parse(
                wireFixture({
                    views: 40,
                    listens: 12,
                    engagement: {
                        avgEngagementScore: 7.5,
                        sentimentBreakdown: { positive: 2, neutral: 1, negative: 0 },
                        scored: 3,
                        pending: 0,
                        gated: 0,
                    },
                }),
            ),
        );
        expect(summarizeReach(p)).toMatchObject({ state: 'tracked', views: 40, listens: 12, replies: 3 });
        expect(engagementState(p)).toBe('scored');
        expect(p.analytics?.sentimentBreakdown).toEqual({ positive: 2, neutral: 1, negative: 0 });
    });

    it('keeps analytics undefined when nothing was observed (untracked, not zero)', () => {
        const p = toPromptItem(PromptWireSchema.parse(wireFixture()));
        expect(p.analytics).toBeUndefined();
        expect(summarizeReach(p)).toEqual({ state: 'untracked' });
    });
});

describe('toPromptItem', () => {
    it('flattens the wire shape', () => {
        const p = toPromptItem(PromptWireSchema.parse(wireFixture()));
        expect(p).toEqual({
            id: 'prompt-1',
            uri: 'at://did:plc:owner/dev.antiphony.audio.post/prompt-1',
            title: 'What did you think of the finale?',
            audioUrl: 'https://cdn.example/p.m4a',
            durationMs: 8000,
            replyCount: 3,
            status: 'live',
            createdAt: Date.parse('2026-08-01T09:00:00.000Z'),
            lastReplyAt: null,
            transcriptStatus: null,
            analytics: undefined,
        });
    });

    it('prefers an explicit title over the record text', () => {
        const p = toPromptItem(
            PromptWireSchema.parse(
                wireFixture({ record: { text: 'body', title: 'Real title', createdAt: 0 } }),
            ),
        );
        expect(p.title).toBe('Real title');
    });

    // An audio prompt carries the question in the recording, so both text
    // fields being empty is a legitimate state, not a data error.
    it('falls back to a placeholder when title and text are both empty', () => {
        const p = toPromptItem(
            PromptWireSchema.parse(wireFixture({ record: { text: '   ', createdAt: 0 } })),
        );
        expect(p.title).toBe('Untitled prompt');
    });

    it('converts lastReplyAt to epoch ms when present', () => {
        const p = toPromptItem(
            PromptWireSchema.parse(wireFixture({ lastReplyAt: '2026-08-01T10:00:00.000Z' })),
        );
        expect(p.lastReplyAt).toBe(Date.parse('2026-08-01T10:00:00.000Z'));
    });

    it('maps a page', () => {
        const list = PromptListSchema.parse({
            items: [wireFixture(), wireFixture({ uri: 'at://a/b/prompt-2' })],
        });
        expect(toPromptItems(list.items).map((p) => p.id)).toEqual(['prompt-1', 'prompt-2']);
    });
});

describe('findLivePrompt', () => {
    it('returns null when nothing is live', () => {
        expect(findLivePrompt([item({ status: 'archived' })])).toBeNull();
    });

    it('returns null for an empty list', () => {
        expect(findLivePrompt([])).toBeNull();
    });

    it('ignores archived prompts', () => {
        const live = item({ id: 'live-one', status: 'live', createdAt: 5 });
        const found = findLivePrompt([item({ id: 'old', status: 'archived', createdAt: 99 }), live]);
        expect(found?.id).toBe('live-one');
    });

    // Several live prompts is the normal case, not a paid edge case: the
    // one-live-prompt cap was never built and is probably going away
    // (docs/feature-gates.md). Pick deterministically, not whatever sorted first.
    it('picks the newest when several are live', () => {
        const found = findLivePrompt([
            item({ id: 'older', createdAt: 1 }),
            item({ id: 'newest', createdAt: 3 }),
            item({ id: 'middle', createdAt: 2 }),
        ]);
        expect(found?.id).toBe('newest');
    });
});

describe('transcript status', () => {
    it('reads embed.processing.transcribe onto the item', () => {
        const p = toPromptItem(
            PromptWireSchema.parse(
                wireFixture({
                    embed: {
                        url: 'https://cdn.example/p.m4a',
                        processing: { transcribe: 'pending', trim: 'ready' },
                    },
                }),
            ),
        );
        expect(p.transcriptStatus).toBe('pending');
    });

    it('is null for a prompt that never asked for one', () => {
        expect(toPromptItem(PromptWireSchema.parse(wireFixture())).transcriptStatus).toBeNull();
    });

    it('parses the transcribe response', () => {
        expect(TranscribeResponseSchema.parse({ transcriptStatus: 'ready' }).transcriptStatus).toBe('ready');
        expect(() => TranscribeResponseSchema.parse({ transcriptStatus: 'done' })).toThrow();
    });
});

describe('captionsState', () => {
    const audio = 'https://cdn.example/p.m4a';

    it('offers nothing for a prompt with no audio', () => {
        expect(captionsState({ audioUrl: null, transcriptStatus: null })).toBe('none');
        expect(captionsState({ audioUrl: null, transcriptStatus: 'ready' })).toBe('none');
    });

    it('reports ready and pending as they are', () => {
        expect(captionsState({ audioUrl: audio, transcriptStatus: 'ready' })).toBe('ready');
        expect(captionsState({ audioUrl: audio, transcriptStatus: 'pending' })).toBe('pending');
    });

    it('offers captions when never asked, failed or skipped — asking again is safe', () => {
        expect(captionsState({ audioUrl: audio, transcriptStatus: null })).toBe('offer');
        expect(captionsState({ audioUrl: audio, transcriptStatus: 'failed' })).toBe('offer');
        expect(captionsState({ audioUrl: audio, transcriptStatus: 'skipped' })).toBe('offer');
    });
});
