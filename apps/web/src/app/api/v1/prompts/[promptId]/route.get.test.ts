import { describe, it, expect, vi, beforeEach, MockedFunction, Mocked } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));

vi.mock('@/lib/api/auth-helper', () => ({
    getAuthenticatedUid: vi.fn(),
}));

vi.mock('@/services/prompts', () => ({
    promptService: {
        getPromptData: vi.fn(),
        // unused by GET, included so the route's imports don't break the mock
        getPromptRecord: vi.fn(),
        deletePrompt: vi.fn(),
    },
}));

vi.mock('@/services/organizations', () => ({
    organizationService: {
        isMember: vi.fn().mockResolvedValue(false),
    },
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

const mockGetAuthenticatedUid = getAuthenticatedUid as MockedFunction<typeof getAuthenticatedUid>;
const mockPromptService = promptService as Mocked<typeof promptService>;

// Build a plausible PromptView with every owner-only field populated so the
// projection has something to strip. The route casts through the service's
// declared return type, so `as never` is used to keep test ergonomics loose.
const makePrompt = (overrides: Partial<{ authorId: string; status: string; visibility: string }> = {}) => ({
    record: {
        id: 'p1',
        authorId: overrides.authorId ?? 'owner-uid',
        status: overrides.status ?? 'live',
        title: 'Test prompt',
    },
    // Full ProfileViewAdmin-shaped author: the hydration path today parses
    // user docs through the widest profile schema, so author objects arrive
    // carrying PII and admin fields. The public projection must strip them.
    author: {
        id: overrides.authorId ?? 'owner-uid',
        handle: 'owner',
        displayName: 'Owner Name',
        avatarUrl: 'https://example.com/a.jpg',
        bio: 'hi',
        stats: { followers: 10, following: 5, prompts: 3 },
        isVerified: false,
        // PII / admin fields that must never reach a non-owner response.
        email: 'owner@example.com',
        phoneNumber: '+15555550100',
        lastSeenAt: new Date('2026-04-01'),
        unreadReplyCount: 7,
        newReplierCount: 2,
        settings: { notifications: true, theme: 'dark' },
        blockedUsers: ['bad-actor'],
        reportCount: 0,
        isBanned: false,
    },
    replyCount: 3,
    likeCount: 1,
    visibility: overrides.visibility ?? 'public',
    // Owner-only prompt-level fields — presence here is the point of the stripping test.
    analytics: { views: 100, listens: 50 },
    moderation: { flagged: false },
    aiScore: 0.87,
    aiLabels: ['friendly'],
    aiSummary: 'A nice prompt',
    aiStatus: 'complete',
    transcription: 'Hello world',
});

const req = (opts: { query?: string } = {}) =>
    new NextRequest(`http://localhost:3000/api/v1/prompts/p1${opts.query ?? ''}`);

const params = () => ({ params: Promise.resolve({ promptId: 'p1' }) });

describe('GET /api/v1/prompts/[promptId]', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('returns 404 when the prompt does not exist', async () => {
        mockGetAuthenticatedUid.mockResolvedValue(null);
        mockPromptService.getPromptData.mockResolvedValue(null);

        const res = await GET(req(), params());
        expect(res.status).toBe(404);
    });

    it('returns the public projection for an anonymous viewer on a live prompt', async () => {
        mockGetAuthenticatedUid.mockResolvedValue(null);
        mockPromptService.getPromptData.mockResolvedValue(makePrompt() as never);

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        // Public fields preserved
        expect(body.data.record.id).toBe('p1');
        expect(body.data.replyCount).toBe(3);
        // Owner-only prompt fields stripped
        expect(body.data.analytics).toBeUndefined();
        expect(body.data.moderation).toBeUndefined();
        expect(body.data.aiScore).toBeUndefined();
        expect(body.data.aiLabels).toBeUndefined();
        expect(body.data.aiSummary).toBeUndefined();
        expect(body.data.aiStatus).toBeUndefined();
        expect(body.data.transcription).toBeUndefined();
    });

    it('narrows the author to ProfileViewBasic (no PII or admin fields)', async () => {
        mockGetAuthenticatedUid.mockResolvedValue(null);
        mockPromptService.getPromptData.mockResolvedValue(makePrompt() as never);

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        // Basic fields preserved
        expect(body.data.author.id).toBe('owner-uid');
        expect(body.data.author.handle).toBe('owner');
        expect(body.data.author.displayName).toBe('Owner Name');
        expect(body.data.author.avatarUrl).toBe('https://example.com/a.jpg');
        expect(body.data.author.stats).toEqual({ followers: 10, following: 5, prompts: 3 });
        // PII stripped
        expect(body.data.author.email).toBeUndefined();
        expect(body.data.author.phoneNumber).toBeUndefined();
        expect(body.data.author.lastSeenAt).toBeUndefined();
        expect(body.data.author.unreadReplyCount).toBeUndefined();
        expect(body.data.author.newReplierCount).toBeUndefined();
        expect(body.data.author.settings).toBeUndefined();
        // Admin fields stripped
        expect(body.data.author.blockedUsers).toBeUndefined();
        expect(body.data.author.reportCount).toBeUndefined();
        expect(body.data.author.isBanned).toBeUndefined();
    });

    it('returns 404 for a non-owner on a private prompt even when status is live', async () => {
        mockGetAuthenticatedUid.mockResolvedValue('other-uid');
        mockPromptService.getPromptData.mockResolvedValue(
            makePrompt({ status: 'live', visibility: 'private' }) as never,
        );

        const res = await GET(req(), params());
        expect(res.status).toBe(404);
    });

    it('returns the full view for the owner on a private prompt (owner can see their own)', async () => {
        mockGetAuthenticatedUid.mockResolvedValue('owner-uid');
        mockPromptService.getPromptData.mockResolvedValue(
            makePrompt({ status: 'live', visibility: 'private' }) as never,
        );

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data.visibility).toBe('private');
        expect(body.data.aiSummary).toBe('A nice prompt');
        // Owner responses preserve the full author shape (no narrowing).
        expect(body.data.author.email).toBe('owner@example.com');
    });

    it('returns the public projection for a non-owner authenticated viewer on a live prompt', async () => {
        mockGetAuthenticatedUid.mockResolvedValue('other-uid');
        mockPromptService.getPromptData.mockResolvedValue(makePrompt() as never);

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data.aiSummary).toBeUndefined();
        expect(body.data.analytics).toBeUndefined();
    });

    it('returns the full view (with owner-only fields) when the viewer IS the author', async () => {
        mockGetAuthenticatedUid.mockResolvedValue('owner-uid');
        mockPromptService.getPromptData.mockResolvedValue(makePrompt() as never);

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data.analytics).toEqual({ views: 100, listens: 50 });
        expect(body.data.aiSummary).toBe('A nice prompt');
        expect(body.data.transcription).toBe('Hello world');
    });

    it('returns 404 for a non-owner on an archived prompt (does not leak existence)', async () => {
        mockGetAuthenticatedUid.mockResolvedValue('other-uid');
        mockPromptService.getPromptData.mockResolvedValue(makePrompt({ status: 'archived' }) as never);

        const res = await GET(req(), params());
        expect(res.status).toBe(404);
    });

    it('returns the full view for the owner on an archived prompt', async () => {
        mockGetAuthenticatedUid.mockResolvedValue('owner-uid');
        mockPromptService.getPromptData.mockResolvedValue(makePrompt({ status: 'archived' }) as never);

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data.record.status).toBe('archived');
        expect(body.data.aiSummary).toBe('A nice prompt');
    });

    it('returns 404 for an anonymous viewer on a non-live prompt', async () => {
        mockGetAuthenticatedUid.mockResolvedValue(null);
        mockPromptService.getPromptData.mockResolvedValue(makePrompt({ status: 'draft' }) as never);

        const res = await GET(req(), params());
        expect(res.status).toBe(404);
    });
});
