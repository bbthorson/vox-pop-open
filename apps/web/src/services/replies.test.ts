import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock server-only before importing anything else
vi.mock('server-only', () => { return {}; });

import { ReplyService } from './replies';
import type { ReplyDependencies } from './replies-dependencies';
import { hydrationService } from './hydration';
import { userService } from './users';
import { NotFoundError } from 'shared/errors';

vi.mock('./hydration', () => ({
    hydrationService: {
        hydrateReply: vi.fn(),
    },
}));

vi.mock('./users', () => ({
    userService: {
        ensureUserExists: vi.fn(),
    },
}));

function makeMockDeps(): ReplyDependencies {
    return {
        queryByPromptId: vi.fn().mockResolvedValue([]),
        queryByPromptIds: vi.fn().mockResolvedValue([]),
        getReplyById: vi.fn().mockResolvedValue(null),
        getRepliesByIds: vi.fn().mockResolvedValue([]),
        newReplyId: vi.fn().mockReturnValue('reply-new-id'),
        updateReply: vi.fn().mockResolvedValue(undefined),
        bulkUpdateReplies: vi.fn().mockResolvedValue(undefined),
        markReplyRead: vi.fn().mockResolvedValue(undefined),
        bulkMarkRepliesRead: vi.fn().mockResolvedValue(undefined),
        newActivityId: vi.fn().mockReturnValue('activity-new-id'),
        createReplyWithCounterIncrement: vi.fn().mockResolvedValue(undefined),
        now: vi.fn().mockReturnValue(new Date('2026-04-17T00:00:00Z')),
    };
}

describe('ReplyService', () => {
    let replyService: ReplyService;
    let mockDeps: ReplyDependencies;

    beforeEach(() => {
        mockDeps = makeMockDeps();
        replyService = new ReplyService(mockDeps);

        vi.clearAllMocks();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (hydrationService.hydrateReply as any).mockImplementation((r: any) => Promise.resolve(r));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (userService.ensureUserExists as any).mockResolvedValue(true);
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    describe('createReplyTransaction', () => {
        it('delegates the atomic write to deps.createReplyWithCounterIncrement with the validated reply and an activity record', async () => {
            const input = {
                promptId: 'prompt-123',
                audioUrl: 'https://example.com/audio.webm',
            };
            const userId = 'user-456';

            await replyService.createReplyTransaction(userId, input);

            expect(mockDeps.createReplyWithCounterIncrement).toHaveBeenCalledTimes(1);
            const [reply, activity] = vi.mocked(mockDeps.createReplyWithCounterIncrement).mock.calls[0];

            expect(reply).toMatchObject({
                id: 'reply-new-id',
                promptId: input.promptId,
                authorId: userId,
                audioUrl: input.audioUrl,
                status: 'live',
            });

            // Atomicity contract: activity must travel with the reply so that
            // it's either both written or neither written.
            expect(activity).toMatchObject({
                id: 'activity-new-id',
                type: 'Reply',
                actor: userId,
                object: reply,
            });
        });

        it('propagates NotFoundError when deps reports the prompt does not exist', async () => {
            const input = {
                promptId: 'prompt-missing',
                audioUrl: 'https://example.com/audio.webm',
            };
            const userId = 'user-456';

            vi.mocked(mockDeps.createReplyWithCounterIncrement).mockRejectedValue(
                new NotFoundError('Prompt prompt-missing does not exist.'),
            );

            await expect(replyService.createReplyTransaction(userId, input))
                .rejects
                .toThrow('Prompt prompt-missing does not exist');
        });
    });
});
