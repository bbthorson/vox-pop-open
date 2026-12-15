import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Context } from 'hono';

const listAntiphonyPosts = vi.fn();
const composeRepliesForView = vi.fn();
const readInboxPage = vi.fn();
const loadOwnedThreadContext = vi.fn();
const resolveReplyDownload = vi.fn();
const getPromptAppStates = vi.fn();
const listPeople = vi.fn();
const loadUserProfiles = vi.fn();
const getDisplayNames = vi.fn();
const getNotes = vi.fn();

vi.mock('../../../lib/antiphony-client.js', () => ({
    listAntiphonyPosts: (...args: unknown[]) => listAntiphonyPosts(...args),
}));

vi.mock('../../../lib/composed-reply-view.js', () => ({
    composeRepliesForView: (...args: unknown[]) => composeRepliesForView(...args),
}));

vi.mock('../../../lib/reply-feed.js', async () => {
    const actual = await vi.importActual<typeof import('../../../lib/reply-feed.js')>('../../../lib/reply-feed.js');
    return {
        ...actual,
        readInboxPage: (...args: unknown[]) => readInboxPage(...args),
    };
});

vi.mock('../../../lib/reply-ownership.js', () => ({
    loadOwnedThreadContext: (...args: unknown[]) => loadOwnedThreadContext(...args),
}));

vi.mock('../../../lib/reply-download.js', () => ({
    resolveReplyDownload: (...args: unknown[]) => resolveReplyDownload(...args),
}));

vi.mock('../../../lib/ports/bindings.js', () => ({
    getPromptAppStates: (...args: unknown[]) => getPromptAppStates(...args),
    listPeople: (...args: unknown[]) => listPeople(...args),
    loadUserProfiles: (...args: unknown[]) => loadUserProfiles(...args),
    personEnrichmentsService: {
        getDisplayNames: (...args: unknown[]) => getDisplayNames(...args),
        getNotes: (...args: unknown[]) => getNotes(...args),
    },
}));

import {
    handleGetPersonHistory,
    handleGetReply,
    handleListPrompts,
    handleSearchReplies,
    type McpToolContext,
} from './tools.js';

const mockCtx: McpToolContext = {
    c: {} as Context,
    viewerUid: 'creator-1',
    did: 'did:plc:creator1',
};

function parseToolJson(result: { content: Array<{ text: string }> }): Record<string, unknown> {
    return JSON.parse(result.content[0].text) as Record<string, unknown>;
}

function makeComposedReply(overrides: Record<string, unknown> = {}) {
    return {
        uri: 'at://did:plc:replier1/dev.antiphony.audio.post/reply-1',
        cid: 'bafyreiabc',
        kind: 'reply',
        authorId: 'replier-phone-only',
        author: {
            id: 'replier-phone-only',
            handle: '',
            displayName: '',
            phoneNumber: '+15551234567',
            email: 'secret@example.com',
        },
        record: {
            text: '',
            createdAt: '2026-11-15T12:00:00.000Z',
            reply: {
                root: { uri: 'at://did:plc:creator1/dev.antiphony.audio.post/prompt-1', cid: 'bafyroot' },
                parent: { uri: 'at://did:plc:creator1/dev.antiphony.audio.post/prompt-1', cid: 'bafyroot' },
            },
        },
        embed: {
            url: 'https://cdn.antiphony.dev/audio/reply-1.webm',
            durationMs: 42300,
        },
        transcription: 'Transit in this city has gotten so much faster this year!',
        isRead: false,
        status: 'live',
        sentiment: 'Positive',
        energyLevel: 'High',
        engagementScore: 9,
        notes: 'Great clip for episode 42',
        ...overrides,
    };
}

describe('MCP read-only tools', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        getDisplayNames.mockResolvedValue({});
        getNotes.mockResolvedValue({ notes: '', tags: [], displayName: '' });
    });

    describe('list_prompts', () => {
        it('lists prompts with reply counts, status filtering, and dashboard URLs', async () => {
            listAntiphonyPosts.mockResolvedValueOnce({
                ok: true,
                data: {
                    items: [
                        {
                            uri: 'at://did:plc:creator1/dev.antiphony.audio.post/p-live',
                            record: { title: 'Transit Episode', text: 'Tell us about your commute', createdAt: '2026-11-10T00:00:00Z' },
                            embed: { transcript: { text: 'Hey listeners, how is your commute?' } },
                        },
                        {
                            uri: 'at://did:plc:creator1/dev.antiphony.audio.post/p-arch',
                            record: { title: 'Old Episode', createdAt: '2026-10-01T00:00:00Z' },
                        },
                    ],
                    nextCursor: null,
                },
            });
            getPromptAppStates.mockResolvedValueOnce(
                new Map([
                    ['p-live', { status: 'live', replyCount: 12, lastReplyAt: '2026-11-15T12:00:00Z' }],
                    ['p-arch', { status: 'archived', replyCount: 3 }],
                ]),
            );

            const res = await handleListPrompts(mockCtx, { status: 'live' });
            expect('isError' in res).toBe(false);
            const data = parseToolJson(res);
            expect(data.items).toHaveLength(1);
            expect((data.items as Array<Record<string, unknown>>)[0]).toMatchObject({
                postId: 'p-live',
                title: 'Transit Episode',
                status: 'live',
                replyCount: 12,
                dashboardUrl: 'https://inbox.voxpop.audio/prompts/p-live',
            });
        });
    });

    describe('search_replies', () => {
        it('uses readInboxPage in browse mode and truncates long transcripts', async () => {
            const longText = 'a'.repeat(600);
            readInboxPage.mockResolvedValueOnce({
                ok: true,
                items: [makeComposedReply({ transcription: longText })],
                nextCursor: 'reply-1',
            });
            getDisplayNames.mockResolvedValueOnce({ 'replier-phone-only': 'Regular Caller Pat' });

            const res = await handleSearchReplies(mockCtx, { limit: 10 });
            expect(readInboxPage).toHaveBeenCalledOnce();
            const rawText = res.content[0].text;
            const data = parseToolJson(res);
            const item = (data.items as Array<Record<string, unknown>>)[0];

            expect(item.transcriptTruncated).toBe(true);
            expect((item.transcript as string).length).toBeLessThanOrEqual(501);
            expect(item.author).toEqual({
                id: 'replier-phone-only',
                viewerDisplayName: 'Regular Caller Pat',
            });
            // PII redaction contract: no phone or email anywhere in output.
            expect(rawText).not.toContain('+15551234567');
            expect(rawText).not.toContain('phoneNumber');
            expect(rawText).not.toContain('secret@example.com');
            expect(rawText).not.toContain('email');
        });

        it('filters by transcript query and Clef scores in scan mode and surfaces scanNote', async () => {
            listAntiphonyPosts.mockResolvedValueOnce({
                ok: true,
                data: {
                    items: [{ uri: 'at://x/c/r1' }, { uri: 'at://x/c/r2' }],
                    nextCursor: 'older-cursor',
                },
            });
            composeRepliesForView.mockResolvedValueOnce([
                makeComposedReply({
                    uri: 'at://x/c/r1',
                    transcription: 'Transit is great',
                    sentiment: 'Positive',
                    energyLevel: 'High',
                    engagementScore: 9,
                }),
                makeComposedReply({
                    uri: 'at://x/c/r2',
                    transcription: 'Transit is okay I guess',
                    sentiment: 'Neutral',
                    energyLevel: 'Low',
                    engagementScore: 4,
                }),
            ]);

            const res = await handleSearchReplies(mockCtx, {
                query: 'transit',
                sentiment: 'Positive',
                energyLevel: 'High',
                minEngagementScore: 8,
            });
            const data = parseToolJson(res);
            expect(data.items).toHaveLength(1);
            expect((data.items as Array<Record<string, unknown>>)[0].replyId).toBe('r1');
            expect(data.scanNote).toContain('most recent replies');
        });
    });

    describe('get_reply', () => {
        it('returns full untruncated transcript, playback URL, and strips PII', async () => {
            const fullTranscript = 'word '.repeat(200).trim();
            loadOwnedThreadContext.mockResolvedValueOnce({
                ok: true,
                target: {
                    uri: 'at://did:plc:replier1/dev.antiphony.audio.post/reply-1',
                    embed: { url: 'https://cdn.antiphony.dev/audio/reply-1.webm' },
                },
                root: {
                    uri: 'at://did:plc:creator1/dev.antiphony.audio.post/prompt-1',
                },
            });
            composeRepliesForView.mockResolvedValueOnce([
                makeComposedReply({ transcription: fullTranscript }),
            ]);
            resolveReplyDownload.mockResolvedValueOnce({
                url: 'https://api.voxpop.audio/api/v1/media/tok123',
                filename: 'reply-1.mp3',
                format: 'mp3',
                expiresAt: '2026-12-03T17:05:00.000Z',
            });

            const res = await handleGetReply(mockCtx, { replyId: 'reply-1' });
            const rawText = res.content[0].text;
            const data = parseToolJson(res);

            expect(data.transcript).toBe(fullTranscript);
            expect(data.playbackUrl).toBe('https://api.voxpop.audio/api/v1/media/tok123');
            expect(data.dashboardUrl).toBe('https://inbox.voxpop.audio/prompts/prompt-1?replyId=reply-1');
            expect(rawText).not.toContain('+15551234567');
            expect(rawText).not.toContain('phoneNumber');
            expect(rawText).not.toContain('secret@example.com');
        });

        it('refuses replies not owned by the viewer (cross-user isolation)', async () => {
            loadOwnedThreadContext.mockResolvedValueOnce({
                ok: false,
                status: 403,
                errorBody: { success: false, error: { message: 'Forbidden' } },
            });

            const res = await handleGetReply(mockCtx, { replyId: 'someone-elses-reply' });
            expect('isError' in res && res.isError).toBe(true);
            expect(res.content[0].text).toContain('not owned');
        });
    });

    describe('get_person_history', () => {
        it('returns CRM notes, tags, counts, and recent replies with PII stripped', async () => {
            listPeople.mockResolvedValueOnce([
                {
                    personUid: 'replier-phone-only',
                    totalReplies: 3,
                    firstReplyAt: '2026-09-01T00:00:00Z',
                    lastReplyAt: '2026-11-15T12:00:00Z',
                },
            ]);
            loadUserProfiles.mockResolvedValueOnce(
                new Map([
                    [
                        'replier-phone-only',
                        {
                            id: 'replier-phone-only',
                            handle: '',
                            displayName: 'Pat',
                            phoneNumber: '+15559876543',
                            email: 'pat@example.com',
                        },
                    ],
                ]),
            );
            getDisplayNames.mockResolvedValueOnce({ 'replier-phone-only': 'Pat (Transit Beat)' });
            getNotes.mockResolvedValueOnce({
                notes: 'Always calls in with great stories',
                tags: ['vip', 'transit'],
                displayName: 'Pat (Transit Beat)',
            });
            listAntiphonyPosts.mockResolvedValueOnce({
                ok: true,
                data: {
                    items: [{ uri: 'at://x/c/reply-1', authorId: 'replier-phone-only' }],
                    nextCursor: null,
                },
            });
            composeRepliesForView.mockResolvedValueOnce([makeComposedReply()]);

            const res = await handleGetPersonHistory(mockCtx, { personId: 'replier-phone-only' });
            const rawText = res.content[0].text;
            const data = parseToolJson(res);

            expect(data.notes).toBe('Always calls in with great stories');
            expect(data.tags).toEqual(['vip', 'transit']);
            expect(data.totalReplies).toBe(3);
            expect(data.recentReplies).toHaveLength(1);
            expect(rawText).not.toContain('+15559876543');
            expect(rawText).not.toContain('+15551234567');
            expect(rawText).not.toContain('pat@example.com');
            expect(rawText).not.toContain('phoneNumber');
        });

        it('refuses people outside the viewer audience', async () => {
            listPeople.mockResolvedValueOnce([]);
            const res = await handleGetPersonHistory(mockCtx, { personId: 'other-creators-listener' });
            expect('isError' in res && res.isError).toBe(true);
            expect(res.content[0].text).toContain('not found');
        });
    });
});
