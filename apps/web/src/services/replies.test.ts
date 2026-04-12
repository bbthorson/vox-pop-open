import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock server-only before importing anything else
vi.mock('server-only', () => { return {}; });

import { ReplyService } from './replies';
import { hydrationService } from './hydration';
import { userService } from './users';

// Mock dependencies
vi.mock('@/lib/firebase/admin', () => ({
    getAdminDb: vi.fn(),
}));

vi.mock('./hydration', () => ({
    hydrationService: {
        hydrateReply: vi.fn(),
    }
}));

vi.mock('./users', () => ({
    userService: {
        ensureUserExists: vi.fn(),
    }
}));

// Mock firebase-admin
vi.mock('firebase-admin', () => ({
    firestore: {
        FieldValue: {
            increment: (n: number) => ({ method: 'increment', value: n }),
            serverTimestamp: () => ({ method: 'serverTimestamp' }),
        },
        Timestamp: {
            now: () => new Date(),
        }
    }
}));

describe('ReplyService', () => {
    let replyService: ReplyService;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let mockDb: any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let mockTransaction: any;

    beforeEach(() => {
        mockTransaction = {
            get: vi.fn(),
            set: vi.fn(),
            update: vi.fn(),
        };

        mockDb = {
            collection: vi.fn(() => ({
                doc: vi.fn((id) => ({
                    id: id || 'new-id',
                    get: vi.fn().mockResolvedValue({
                        exists: true,
                        data: () => ({})
                    })
                })),
            })),
            runTransaction: vi.fn(async (callback) => {
                return await callback(mockTransaction);
            }),
        };

        replyService = new ReplyService(mockDb);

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
        it('should run a transaction that saves the reply and increments prompt count', async () => {
            const input = {
                promptId: 'prompt-123',
                audioUrl: 'https://example.com/audio.webm',
            };
            const userId = 'user-456';

            // Mock prompt exists check in transaction
            mockTransaction.get.mockResolvedValue({ exists: true });

            await replyService.createReplyTransaction(userId, input);

            // Verify transaction was run
            expect(mockDb.runTransaction).toHaveBeenCalled();

            // Verify prompt check
            expect(mockTransaction.get).toHaveBeenCalled();

            // Verify reply creation (set)
            expect(mockTransaction.set).toHaveBeenCalledWith(
                expect.objectContaining({ id: expect.any(String) }), // The reply ref
                expect.objectContaining({ // The reply data
                    promptId: input.promptId,
                    authorId: userId,
                    audioUrl: input.audioUrl,
                    status: 'live'
                })
            );

            // Verify prompt update (increment)
            expect(mockTransaction.update).toHaveBeenCalledWith(
                expect.objectContaining({ id: 'prompt-123' }), // The prompt ref
                expect.objectContaining({
                    replyCount: expect.objectContaining({ method: 'increment', value: 1 }),
                    lastReplyAt: expect.objectContaining({ method: 'serverTimestamp' })
                })
            );
        });

        it('should throw if prompt does not exist', async () => {
            const input = {
                promptId: 'prompt-missing',
                audioUrl: 'https://example.com/audio.webm',
            };
            const userId = 'user-456';

            // Mock prompt DOES NOT exist
            mockTransaction.get.mockResolvedValue({ exists: false });

            await expect(replyService.createReplyTransaction(userId, input))
                .rejects
                .toThrow('Prompt prompt-missing does not exist');
        });
    });
});
