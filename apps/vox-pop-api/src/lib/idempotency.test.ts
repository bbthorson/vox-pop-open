import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';

/** Mirror of the (private) docId derivation in idempotency.ts. */
function expectedDocId(uid: string, key: string): string {
    return `${uid}_${createHash('sha256').update(key).digest('hex')}`;
}

/**
 * Unit tests for `checkIdempotency` / `saveIdempotencyResult` / `failIdempotency`.
 * Ported from `apps/core-api/src/lib/idempotency.test.ts` plus new
 * `failIdempotency` coverage.
 *
 * The critical property under test (M5 security fix, carried over from
 * core-api): two different callers sending the *same* raw Idempotency-Key
 * must get independent Firestore documents so that user A's cached response
 * is never returned to user B.
 */

// ---------------------------------------------------------------------------
// Firestore mock — records which doc IDs were read/written/deleted so tests
// can assert on them.
// ---------------------------------------------------------------------------

type DocData = { status?: string; response?: unknown; createdAt?: { toMillis?: () => number } } | undefined;
type DocStub = {
    get: () => Promise<{ exists: boolean; data: () => DocData }>;
    set: (data: unknown, opts?: unknown) => void;
    delete: () => Promise<void>;
};
const docSpy = vi.fn<(id: string) => DocStub>();

vi.mock('./firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (_name: string) => ({
            doc: (id: string) => docSpy(id),
        }),
        // Delegates straight to whatever DocStub `docSpy` returned for the ref
        // in question, so a test's `get`/`set`/`delete` mocks reflect real
        // doc state across a checkIdempotency call — not a hardcoded stub
        // disconnected from it (needed to exercise the existing-doc branches:
        // TTL expiry, `processing`, `completed`, and the stale-processing reset).
        runTransaction: async (fn: (t: unknown) => Promise<unknown>) => {
            const txGet = async (ref: DocStub) => ref.get();
            const txSet = (ref: DocStub, data: unknown, opts?: unknown) => ref.set(data, opts);
            return fn({ get: txGet, set: txSet });
        },
    }),
    getAdmin: () => ({
        firestore: { FieldValue: { serverTimestamp: () => 'SERVER_TS' }, Timestamp: { fromMillis: (ms: number) => ({ _ms: ms }) } },
    }),
}));

// We also need the real admin FieldValue used inside checkIdempotency. The
// firebase-admin import is resolved via the mock above.

process.env.LOG_LEVEL = 'silent';

// ---------------------------------------------------------------------------
// Import after mocks are registered
// ---------------------------------------------------------------------------

const { checkIdempotency, saveIdempotencyResult, failIdempotency } = await import('./idempotency.js');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a minimal Hono-compatible context with a given idempotency header. */
function makeCtx(uid: string, idempotencyKey: string | null) {
    return {
        req: {
            header: (name: string) => (name === 'idempotency-key' ? idempotencyKey : null),
        },
        get: (key: string) => (key === 'requestId' ? 'test-req' : undefined),
    } as unknown as Parameters<typeof checkIdempotency>[0];
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('checkIdempotency / saveIdempotencyResult — per-user namespacing (M5)', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        // Default: doc spy returns a "get" that resolves with no existing doc
        docSpy.mockReturnValue({
            get: async () => ({ exists: false, data: () => undefined }),
            set: vi.fn(),
            delete: vi.fn(),
        });
    });

    it('returns null when no Idempotency-Key header is present', async () => {
        const ctx = makeCtx('uid-a', null);
        const result = await checkIdempotency(ctx, 'uid-a');
        expect(result).toBeNull();
    });

    it('uses a doc ID prefixed by the uid (not the raw key)', async () => {
        const capturedDocIds: string[] = [];
        docSpy.mockImplementation((id: string) => {
            capturedDocIds.push(id);
            return {
                get: async () => ({ exists: false, data: () => undefined }),
                set: vi.fn(),
                delete: vi.fn(),
            };
        });

        const ctx = makeCtx('user-alpha', 'my-key-123');
        await checkIdempotency(ctx, 'user-alpha');

        // At least one call should have the uid_ prefix.
        expect(capturedDocIds.some((id) => id.startsWith('user-alpha_'))).toBe(true);
        expect(capturedDocIds.some((id) => id === 'my-key-123')).toBe(false);
    });

    it('uses DIFFERENT doc IDs for two users with the SAME raw key (cross-user isolation)', async () => {
        const capturedDocIds: string[] = [];
        docSpy.mockImplementation((id: string) => {
            capturedDocIds.push(id);
            return {
                get: async () => ({ exists: false, data: () => undefined }),
                set: vi.fn(),
                delete: vi.fn(),
            };
        });

        const key = 'shared-key';

        const ctxA = makeCtx('user-A', key);
        const ctxB = makeCtx('user-B', key);

        await checkIdempotency(ctxA, 'user-A');
        await checkIdempotency(ctxB, 'user-B');

        const idsForA = capturedDocIds.filter((id) => id.startsWith('user-A_'));
        const idsForB = capturedDocIds.filter((id) => id.startsWith('user-B_'));

        // Both users hit a doc prefixed by their own uid.
        expect(idsForA.length).toBeGreaterThan(0);
        expect(idsForB.length).toBeGreaterThan(0);

        // The doc IDs are DIFFERENT — no cross-user collision.
        expect(idsForA[0]).not.toBe(idsForB[0]);
        expect(idsForA[0]).toBe(expectedDocId('user-A', key));
        expect(idsForB[0]).toBe(expectedDocId('user-B', key));
    });

    it('produces a path-safe doc ID when the key contains "/" (no subcollection)', async () => {
        const capturedDocIds: string[] = [];
        docSpy.mockImplementation((id: string) => {
            capturedDocIds.push(id);
            return {
                get: async () => ({ exists: false, data: () => undefined }),
                set: vi.fn(),
                delete: vi.fn(),
            };
        });

        // A `/` in the raw key would otherwise make Firestore treat the doc ID
        // as a subcollection path. Hashing keeps every doc ID flat + path-safe.
        const ctx = makeCtx('user-slash', 'some/evil/../key');
        await checkIdempotency(ctx, 'user-slash');

        expect(capturedDocIds.length).toBeGreaterThan(0);
        for (const id of capturedDocIds) {
            expect(id).not.toContain('/');
            expect(id).toBe(expectedDocId('user-slash', 'some/evil/../key'));
        }
    });

    it('returns the cached response when status is completed', async () => {
        docSpy.mockReturnValue({
            get: async () => ({
                exists: true,
                data: () => ({ status: 'completed', response: { success: true, data: { postId: 'p-1' } } }),
            }),
            set: vi.fn(),
            delete: vi.fn(),
        });

        const ctx = makeCtx('uid-a', 'k1');
        const result = await checkIdempotency(ctx, 'uid-a');

        expect(result).toEqual({ cached: { success: true, data: { postId: 'p-1' } } });
    });

    it('throws IdempotencyInProgressError for a processing record within the timeout window', async () => {
        docSpy.mockReturnValue({
            get: async () => ({
                exists: true,
                data: () => ({ status: 'processing', createdAt: { toMillis: () => Date.now() - 60_000 } }), // 1 min old
            }),
            set: vi.fn(),
            delete: vi.fn(),
        });

        const ctx = makeCtx('uid-a', 'k1');
        await expect(checkIdempotency(ctx, 'uid-a')).rejects.toThrow('Request already in progress');
    });

    it('treats a processing record older than the processing-timeout as stale and lets the retry proceed', async () => {
        const setSpy = vi.fn();
        docSpy.mockReturnValue({
            get: async () => ({
                exists: true,
                // 20 minutes old — past the 15-minute processing-timeout, well
                // under the 24h TTL. Simulates a crash between marking
                // `processing` and either completing or calling `failIdempotency`.
                data: () => ({ status: 'processing', createdAt: { toMillis: () => Date.now() - 20 * 60 * 1000 } }),
            }),
            set: setSpy,
            delete: vi.fn(),
        });

        const ctx = makeCtx('uid-a', 'k1');
        const result = await checkIdempotency(ctx, 'uid-a');

        expect(result).toBeNull();
        expect(setSpy).toHaveBeenCalledWith(expect.objectContaining({ status: 'processing' }), undefined);
    });

    it('resets an entirely TTL-expired record (24h+) and lets the request proceed as fresh', async () => {
        docSpy.mockReturnValue({
            get: async () => ({
                exists: true,
                data: () => ({ status: 'completed', createdAt: { toMillis: () => Date.now() - 25 * 60 * 60 * 1000 } }),
            }),
            set: vi.fn(),
            delete: vi.fn(),
        });

        const ctx = makeCtx('uid-a', 'k1');
        const result = await checkIdempotency(ctx, 'uid-a');

        expect(result).toBeNull();
    });

    it('saveIdempotencyResult also uses the uid-prefixed doc ID', async () => {
        const capturedDocIds: string[] = [];
        docSpy.mockImplementation((id: string) => {
            capturedDocIds.push(id);
            return {
                get: async () => ({ exists: false, data: () => undefined }),
                set: vi.fn(),
                delete: vi.fn(),
            };
        });

        const ctx = makeCtx('user-save', 'save-key');
        await saveIdempotencyResult(ctx, 'user-save', { success: true, data: { promptId: 'p-1' } });

        expect(capturedDocIds.some((id) => id === expectedDocId('user-save', 'save-key'))).toBe(true);
        expect(capturedDocIds.some((id) => id === 'save-key')).toBe(false);
    });
});

describe('failIdempotency', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('does nothing when no Idempotency-Key header is present', async () => {
        docSpy.mockReturnValue({
            get: async () => ({ exists: false, data: () => undefined }),
            set: vi.fn(),
            delete: vi.fn(),
        });
        const ctx = makeCtx('uid-a', null);

        await failIdempotency(ctx, 'uid-a');

        expect(docSpy).not.toHaveBeenCalled();
    });

    it('deletes the uid-prefixed doc for the presented key', async () => {
        const deleteSpy = vi.fn();
        docSpy.mockReturnValue({
            get: async () => ({ exists: false, data: () => undefined }),
            set: vi.fn(),
            delete: deleteSpy,
        });
        const ctx = makeCtx('user-fail', 'fail-key');

        await failIdempotency(ctx, 'user-fail');

        expect(docSpy).toHaveBeenCalledWith(expectedDocId('user-fail', 'fail-key'));
        expect(deleteSpy).toHaveBeenCalledTimes(1);
    });

    it('a retry after failIdempotency proceeds instead of 409ing', async () => {
        // Simulate: first checkIdempotency marks `processing`, failIdempotency
        // deletes it, second checkIdempotency sees no doc and proceeds (null).
        let exists = false;
        docSpy.mockReturnValue({
            get: async () => ({ exists, data: () => undefined }),
            set: vi.fn(() => {
                exists = true;
            }),
            delete: vi.fn(async () => {
                exists = false;
            }),
        });

        const ctx = makeCtx('user-retry', 'retry-key');

        // First attempt marks processing (mock runTransaction always reports
        // exists:false internally, so this resolves null — proceed).
        const first = await checkIdempotency(ctx, 'user-retry');
        expect(first).toBeNull();

        await failIdempotency(ctx, 'user-retry');

        // Retry should also proceed cleanly (not throw IdempotencyInProgressError).
        const second = await checkIdempotency(ctx, 'user-retry');
        expect(second).toBeNull();
    });
});
