import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';

/**
 * Unit tests for `checkIdempotency` / `saveIdempotencyResult` / `failIdempotency`.
 * Ported from the deleted `apps/core-api`, plus `failIdempotency` coverage.
 *
 * The critical property (the M5 security fix, carried over from core-api): two
 * different callers sending the *same* raw `Idempotency-Key` must get
 * independent records, so user A's cached response is never returned to user B.
 *
 * ## Mocked at the store, not at a database
 *
 * Asserting on how a backend addresses the stored record would tie a security
 * property to one backend's addressing scheme, even though the property itself
 * is backend-independent.
 *
 * What it asserts now is the thing that actually protects users: the key this
 * module *derives and hands to the store*. Whether that key becomes a document
 * id, a primary key, or a KV name is the adapter's business, and the adapter has
 * its own PGlite-backed suite.
 */

/** Mirror of the (private) key derivation in idempotency.ts. */
function expectedKey(uid: string, key: string, method = 'POST', path = '/api/v1/prompts') {
    return { uid, keyHash: createHash('sha256').update(`${method}:${path}:${key}`).digest('hex') };
}

const claim = vi.fn();
const complete = vi.fn(async (_key: unknown, _response: unknown, _policy: unknown) => {});
const release = vi.fn(async (_key: unknown) => {});

vi.mock('./ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('./ports/bindings.js')>()),
    idempotencyStore: { claim, complete, release },
}));

const { checkIdempotency, saveIdempotencyResult, failIdempotency, IdempotencyInProgressError } =
    await import('./idempotency.js');

/** A minimal Hono-compatible context carrying a given idempotency header. */
function makeCtx(idempotencyKey: string | null, method = 'POST', path = '/api/v1/prompts') {
    return {
        req: {
            method,
            path,
            header: (name: string) => (name === 'idempotency-key' ? idempotencyKey : null),
        },
        get: (key: string) => (key === 'requestId' ? 'test-req' : undefined),
    } as unknown as Parameters<typeof checkIdempotency>[0];
}

beforeEach(() => {
    claim.mockResolvedValue({ outcome: 'claimed' });
});

describe('checkIdempotency — per-user namespacing (M5)', () => {
    it('returns null, and touches the store not at all, without the header', async () => {
        expect(await checkIdempotency(makeCtx(null), 'uid-a')).toBeNull();
        expect(claim).not.toHaveBeenCalled();
    });

    it('hashes the raw key and prefixes it with the uid', async () => {
        await checkIdempotency(makeCtx('my-key-123'), 'user-alpha');

        const [key] = claim.mock.calls[0]!;
        expect(key).toEqual(expectedKey('user-alpha', 'my-key-123'));
        // The raw, caller-supplied value must never reach the store.
        expect(key.keyHash).not.toBe('my-key-123');
        expect(key.uid).toBe('user-alpha');
    });

    it('derives DIFFERENT keys for two users sending the SAME raw key', async () => {
        await checkIdempotency(makeCtx('shared-key'), 'user-A');
        await checkIdempotency(makeCtx('shared-key'), 'user-B');

        const [keyA] = claim.mock.calls[0]!;
        const [keyB] = claim.mock.calls[1]!;

        // Without this, A's cached response could be replayed to B, or B could
        // pre-register a key and force a spurious 409 on A.
        expect(keyA).not.toEqual(keyB);
        expect(keyA).toEqual(expectedKey('user-A', 'shared-key'));
        expect(keyB).toEqual(expectedKey('user-B', 'shared-key'));
        // Same raw key + route, so the hash halves match — the uid is what separates
        // them, and it comes from the verified session rather than the header.
        expect(keyA.keyHash).toBe(keyB.keyHash);
    });

    it('derives DIFFERENT keys when the same user reuses a key across different endpoints', async () => {
        await checkIdempotency(makeCtx('reused-key', 'POST', '/api/v1/prompts'), 'user-A');
        await checkIdempotency(makeCtx('reused-key', 'POST', '/api/v1/replies'), 'user-A');

        const [promptKey] = claim.mock.calls[0]!;
        const [replyKey] = claim.mock.calls[1]!;

        expect(promptKey.keyHash).not.toBe(replyKey.keyHash);
        expect(promptKey).toEqual(expectedKey('user-A', 'reused-key', 'POST', '/api/v1/prompts'));
        expect(replyKey).toEqual(expectedKey('user-A', 'reused-key', 'POST', '/api/v1/replies'));
    });

    it('produces a key with no separators, whatever the caller sent', async () => {
        // A raw key containing `/` addressed a *subcollection* on the old
        // backend. Hashing removes the whole class of injection rather than
        // escaping it per-backend, which is why the hash is here and not in an
        // adapter.
        await checkIdempotency(makeCtx('a/b/../c'), 'uid-a');

        const [key] = claim.mock.calls[0]!;
        expect(key).toEqual(expectedKey('uid-a', 'a/b/../c'));
        expect(key.keyHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('replays the stored response when the store says completed', async () => {
        claim.mockResolvedValue({ outcome: 'replay', response: { success: true, data: { id: 'p1' } } });

        expect(await checkIdempotency(makeCtx('k'), 'uid-a')).toEqual({
            cached: { success: true, data: { id: 'p1' } },
        });
    });

    it('throws IdempotencyInProgressError when the store refuses the claim', async () => {
        claim.mockResolvedValue({ outcome: 'in-progress' });

        await expect(checkIdempotency(makeCtx('k'), 'uid-a')).rejects.toBeInstanceOf(
            IdempotencyInProgressError,
        );
    });

    it('proceeds when the claim is granted', async () => {
        expect(await checkIdempotency(makeCtx('k'), 'uid-a')).toBeNull();
        expect(claim).toHaveBeenCalledOnce();
    });
});

describe('saveIdempotencyResult', () => {
    it('completes under the same derived key', async () => {
        await saveIdempotencyResult(makeCtx('my-key-123'), 'user-alpha', { ok: 1 });

        const [key, response] = complete.mock.calls[0]!;
        expect(key).toEqual(expectedKey('user-alpha', 'my-key-123'));
        expect(response).toEqual({ ok: 1 });
    });

    it('is a no-op without the header', async () => {
        await saveIdempotencyResult(makeCtx(null), 'user-alpha', { ok: 1 });
        expect(complete).not.toHaveBeenCalled();
    });
});

describe('failIdempotency', () => {
    it('releases the same derived key, so a legitimate retry is not stuck 409ing', async () => {
        await failIdempotency(makeCtx('my-key-123'), 'user-alpha');

        expect(release).toHaveBeenCalledWith(expectedKey('user-alpha', 'my-key-123'));
    });

    it('is a no-op without the header', async () => {
        await failIdempotency(makeCtx(null), 'user-alpha');
        expect(release).not.toHaveBeenCalled();
    });
});
