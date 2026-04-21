import { describe, it, expect, vi, beforeEach, MockedFunction, Mocked } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));

vi.mock('@/lib/api/auth-helper', () => ({
    getAuthenticatedUid: vi.fn(),
}));

vi.mock('@/services/prompts', () => ({
    promptService: { getPromptData: vi.fn() },
}));

vi.mock('@/services/replies', () => ({
    replyService: { getRepliesForPrompt: vi.fn() },
}));

vi.mock('@/lib/api/rate-limit', () => ({
    rateLimit: vi.fn().mockResolvedValue(null),
    RATE_LIMITS: {
        read: { limit: 60, windowMs: 60 * 1000 },
        write: { limit: 10, windowMs: 60 * 1000 },
        auth: { limit: 5, windowMs: 60 * 1000 },
        hourly: { limit: 20, windowMs: 60 * 60 * 1000 },
        sensitive: { limit: 5, windowMs: 60 * 60 * 1000 },
        burst: { limit: 20, windowMs: 60 * 1000 },
        standard: { limit: 10, windowMs: 60 * 1000 },
    },
}));

import { GET } from './route';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { promptService } from '@/services/prompts';
import { replyService } from '@/services/replies';

const mockGetAuthenticatedUid = getAuthenticatedUid as MockedFunction<typeof getAuthenticatedUid>;
const mockPromptService = promptService as Mocked<typeof promptService>;
const mockReplyService = replyService as Mocked<typeof replyService>;

const makePrompt = (overrides: { authorId?: string; status?: string } = {}) => ({
    record: {
        id: 'p1',
        authorId: overrides.authorId ?? 'owner-uid',
        status: overrides.status ?? 'live',
        title: 'Test prompt',
    },
    author: { id: overrides.authorId ?? 'owner-uid', handle: 'owner' },
});

// Minimal ReplyView fixture with CRM / private fields populated so the
// projection has something to strip for non-author viewers.
const aReply = (overrides: Record<string, unknown> = {}) => ({
    record: {
        id: 'r1',
        promptId: 'p1',
        authorId: 'replier-uid',
        audioUrl: 'https://example.com/a.mp3',
        createdAt: new Date('2026-04-20T00:00:00Z'),
        notes: 'private author notes on the record',
    },
    author: { id: 'replier-uid', handle: 'replier' },
    recipient: { id: 'owner-uid', handle: 'owner' },
    isRead: false,
    isDeleted: false,
    isVerified: false,
    readBy: [],
    // Private / CRM fields that must be stripped for non-author viewers.
    listenerPhoneNumber: '+15555550100',
    authorRating: 5,
    authorTags: ['great'],
    authorNotes: 'private author notes',
    ...overrides,
});

const req = (query?: string) =>
    new NextRequest(`http://localhost:3000/api/v1/prompts/p1/replies${query ?? ''}`);
const params = () => ({ params: Promise.resolve({ promptId: 'p1' }) });

describe('GET /api/v1/prompts/[promptId]/replies', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('returns an empty list when the prompt does not exist (matches in-process silent fallback)', async () => {
        mockGetAuthenticatedUid.mockResolvedValue(null);
        mockPromptService.getPromptData.mockResolvedValue(null);

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body).toEqual({ success: true, data: [] });
    });

    it('returns empty list for a non-author on a non-live prompt (does not leak existence)', async () => {
        mockGetAuthenticatedUid.mockResolvedValue('other-uid');
        mockPromptService.getPromptData.mockResolvedValue(makePrompt({ status: 'archived' }) as never);

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body).toEqual({ success: true, data: [] });
        // The service should not be called — the endpoint short-circuits.
        expect(mockReplyService.getRepliesForPrompt).not.toHaveBeenCalled();
    });

    it('returns stripped ReplyViewPublic[] for an anonymous viewer on a live prompt', async () => {
        mockGetAuthenticatedUid.mockResolvedValue(null);
        mockPromptService.getPromptData.mockResolvedValue(makePrompt() as never);
        mockReplyService.getRepliesForPrompt.mockResolvedValue([aReply()] as never);

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data).toHaveLength(1);
        // CRM / private fields stripped
        expect(body.data[0].listenerPhoneNumber).toBeUndefined();
        expect(body.data[0].authorRating).toBeUndefined();
        expect(body.data[0].authorTags).toBeUndefined();
        expect(body.data[0].authorNotes).toBeUndefined();
        // `record.notes` is also author-private and must be stripped
        expect(body.data[0].record.notes).toBeUndefined();
        // Public fields preserved
        expect(body.data[0].record.id).toBe('r1');
        expect(body.data[0].author.handle).toBe('replier');
    });

    it('returns stripped ReplyViewPublic[] for a non-author authenticated viewer', async () => {
        mockGetAuthenticatedUid.mockResolvedValue('other-uid');
        mockPromptService.getPromptData.mockResolvedValue(makePrompt() as never);
        mockReplyService.getRepliesForPrompt.mockResolvedValue([aReply()] as never);

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data[0].authorNotes).toBeUndefined();
        expect(body.data[0].record.notes).toBeUndefined();
    });

    it('returns full ReplyView[] for the author on their own live prompt', async () => {
        mockGetAuthenticatedUid.mockResolvedValue('owner-uid');
        mockPromptService.getPromptData.mockResolvedValue(makePrompt() as never);
        mockReplyService.getRepliesForPrompt.mockResolvedValue([aReply()] as never);

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data[0].authorNotes).toBe('private author notes');
        expect(body.data[0].authorRating).toBe(5);
        expect(body.data[0].listenerPhoneNumber).toBe('+15555550100');
        expect(body.data[0].record.notes).toBe('private author notes on the record');
    });

    it('returns full ReplyView[] for the author on their own archived prompt', async () => {
        mockGetAuthenticatedUid.mockResolvedValue('owner-uid');
        mockPromptService.getPromptData.mockResolvedValue(
            makePrompt({ status: 'archived' }) as never,
        );
        mockReplyService.getRepliesForPrompt.mockResolvedValue([aReply()] as never);

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data[0].authorNotes).toBe('private author notes');
    });

    it('passes includeArchived=true through to the service', async () => {
        mockGetAuthenticatedUid.mockResolvedValue('owner-uid');
        mockPromptService.getPromptData.mockResolvedValue(makePrompt() as never);
        mockReplyService.getRepliesForPrompt.mockResolvedValue([] as never);

        await GET(req('?includeArchived=true'), params());

        expect(mockReplyService.getRepliesForPrompt).toHaveBeenCalledWith(
            'owner-uid',
            { id: 'p1', authorId: 'owner-uid', status: 'live' },
            expect.objectContaining({ id: 'owner-uid' }),
            { includeArchived: true },
        );
    });

    it('defaults includeArchived to false when the query param is absent', async () => {
        mockGetAuthenticatedUid.mockResolvedValue('owner-uid');
        mockPromptService.getPromptData.mockResolvedValue(makePrompt() as never);
        mockReplyService.getRepliesForPrompt.mockResolvedValue([] as never);

        await GET(req(), params());

        expect(mockReplyService.getRepliesForPrompt).toHaveBeenCalledWith(
            'owner-uid',
            expect.anything(),
            expect.anything(),
            { includeArchived: false },
        );
    });
});
