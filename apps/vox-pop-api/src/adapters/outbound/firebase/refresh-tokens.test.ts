import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';

/**
 * In-memory stand-in for the `web_refresh_tokens` collection, keyed by document
 * ID — which is the token's SHA-256. The tests assert on that directly, because
 * "the raw token is never stored" is what makes a Firestore export useless to
 * an attacker.
 *
 * The fake models transactions and batches well enough for this module's logic
 * (read → decide → write). It does NOT model contention or retries; the real
 * atomicity guarantee is Firestore's, and asserting on a fake's version of it
 * would be testing the fake.
 */
const docs = new Map<string, Record<string, unknown>>();

/**
 * Document refs, memoized by path.
 *
 * `collection().doc()` returns the ref itself in Firestore — the same object
 * you hand to `tx.get()` — so the fake does too. An earlier version wrapped it,
 * which made every transactional read miss and every rotation look like an
 * unknown token.
 */
interface FakeDocRef {
    id: string;
    path: string;
    get(): Promise<ReturnType<typeof snapshotFor>>;
    set(value: Record<string, unknown>): Promise<void>;
    delete(): Promise<void>;
}

const refs = new Map<string, FakeDocRef>();

function refFor(path: string, id: string): FakeDocRef {
    const existing = refs.get(path);
    if (existing) return existing;

    const ref: FakeDocRef = {
        id,
        path,
        get: async () => snapshotFor(path, id),
        set: async (value) => {
            docs.set(path, toStored(value));
        },
        delete: async () => {
            docs.delete(path);
        },
    };
    refs.set(path, ref);
    return ref;
}

/** Firestore writes `Date`s and reads them back as Timestamps. Model that. */
function toStored(value: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(
        Object.entries(value).map(([k, v]) =>
            v instanceof Date ? [k, { toMillis: () => v.getTime() }] : [k, v],
        ),
    );
}

function snapshotFor(path: string, id: string) {
    return {
        id,
        ref: refFor(path, id),
        exists: docs.has(path),
        data: () => docs.get(path),
    };
}

const commitedBatches: string[][] = [];

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (name: string) => ({
            doc: (id: string) => refFor(`${name}/${id}`, id),
            where: (field: string, _op: string, value: unknown) => ({
                get: async () => {
                    const matches = [...docs.entries()]
                        .filter(([path, data]) => path.startsWith(`${name}/`) && data[field] === value)
                        .map(([path]) => snapshotFor(path, path.split('/')[1]));
                    return { empty: matches.length === 0, docs: matches };
                },
            }),
        }),
        runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
            const tx = {
                get: async (ref: { path: string; id: string }) => snapshotFor(ref.path, ref.id),
                set: (ref: { path: string }, value: Record<string, unknown>) => {
                    docs.set(ref.path, toStored(value));
                },
                update: (ref: { path: string }, value: Record<string, unknown>) => {
                    docs.set(ref.path, { ...docs.get(ref.path), ...toStored(value) });
                },
            };
            return fn(tx);
        },
        batch: () => {
            const deletions: string[] = [];
            return {
                delete: (ref: { path: string }) => deletions.push(ref.path),
                commit: async () => {
                    commitedBatches.push([...deletions]);
                    for (const path of deletions) docs.delete(path);
                },
            };
        },
    }),
}));

vi.mock('../../../lib/logger.js', () => ({
    logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const {
    createRefreshToken,
    rotateRefreshToken,
    revokeRefreshFamily,
    revokeRefreshTokenFamily,
    isRefreshToken,
} = await import('./refresh-tokens.js');

/** Mirror of the module's storage layout, for assertions. */
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const storedDoc = (token: string) => docs.get(`web_refresh_tokens/${digest(token)}`);

beforeEach(() => {
    docs.clear();
    refs.clear();
    commitedBatches.length = 0;
});

afterEach(() => {
    vi.useRealTimers();
});

describe('createRefreshToken', () => {
    it('mints a prefixed, high-entropy, opaque token', async () => {
        const { token } = await createRefreshToken('uid-1');

        expect(isRefreshToken(token)).toBe(true);
        expect(token.startsWith('vpr_')).toBe(true);
        // Not a JWT: nothing about a refresh token should be parseable.
        expect(token.split('.')).toHaveLength(1);
        expect(token.length).toBeGreaterThan(40);
    });

    it('stores the DIGEST, never the token', async () => {
        const { token } = await createRefreshToken('uid-1');

        expect(storedDoc(token)).toBeDefined();
        // The credential itself must not appear anywhere in the record.
        expect(JSON.stringify([...docs.keys()])).not.toContain(token);
        expect(JSON.stringify([...docs.values()])).not.toContain(token);
    });

    it('starts a new family when none is given, and joins one when it is', async () => {
        const first = await createRefreshToken('uid-1');
        const second = await createRefreshToken('uid-1');
        expect(first.familyId).not.toBe(second.familyId);

        const sibling = await createRefreshToken('uid-1', first.familyId);
        expect(sibling.familyId).toBe(first.familyId);
    });

    it('records a 5-day expiry and an unspent token', async () => {
        const { token, expiresAt } = await createRefreshToken('uid-1');
        const stored = storedDoc(token)!;

        expect(stored.uid).toBe('uid-1');
        expect(stored.consumedAt).toBeNull();
        const ttlDays = (expiresAt.getTime() - Date.now()) / 86_400_000;
        expect(ttlDays).toBeGreaterThan(4.9);
        expect(ttlDays).toBeLessThanOrEqual(5);
    });
});

describe('rotateRefreshToken', () => {
    it('spends the presented token and issues a successor in the same family', async () => {
        const first = await createRefreshToken('uid-1');
        const result = await rotateRefreshToken(first.token);

        expect(result).toMatchObject({ ok: true, uid: 'uid-1' });
        if (!result.ok) throw new Error('unreachable');

        expect(result.next.familyId).toBe(first.familyId);
        expect(result.next.token).not.toBe(first.token);
        expect(storedDoc(first.token)!.consumedAt).not.toBeNull();
        expect(storedDoc(result.next.token)!.consumedAt).toBeNull();
    });

    it('lets a chain rotate repeatedly', async () => {
        let current = (await createRefreshToken('uid-1')).token;
        for (let i = 0; i < 5; i++) {
            const result = await rotateRefreshToken(current);
            expect(result.ok).toBe(true);
            if (!result.ok) throw new Error('unreachable');
            current = result.next.token;
        }
        await expect(rotateRefreshToken(current)).resolves.toMatchObject({ ok: true });
    });

    it('rejects a token that was never issued', async () => {
        await expect(rotateRefreshToken('vpr_nonexistent')).resolves.toEqual({
            ok: false,
            reason: 'unknown',
        });
    });

    it('rejects a token of the wrong class without touching the store', async () => {
        // A `vps_` browser session is an API credential, not a refresh token.
        // Accepting one here would let an access token mint fresh sessions.
        await expect(rotateRefreshToken('vps_browser_token')).resolves.toEqual({
            ok: false,
            reason: 'unknown',
        });
    });

    it('rejects an expired token', async () => {
        vi.useFakeTimers();
        const { token } = await createRefreshToken('uid-1');
        vi.advanceTimersByTime(6 * 86_400_000); // past the 5-day TTL

        await expect(rotateRefreshToken(token)).resolves.toEqual({
            ok: false,
            reason: 'expired',
        });
    });

    describe('reuse detection', () => {
        it('issues a sibling instead of failing when reused inside the grace window', async () => {
            // Honest clients race: a prefetch alongside the navigation that
            // triggered it. Punishing that logs the real user out.
            vi.useFakeTimers();
            const first = await createRefreshToken('uid-1');

            const a = await rotateRefreshToken(first.token);
            vi.advanceTimersByTime(10_000); // < 30s grace
            const b = await rotateRefreshToken(first.token);

            expect(a.ok).toBe(true);
            expect(b.ok).toBe(true);
            if (!a.ok || !b.ok) throw new Error('unreachable');
            expect(b.next.token).not.toBe(a.next.token);
            expect(b.next.familyId).toBe(first.familyId);
        });

        it('KILLS THE FAMILY when a spent token is replayed after the grace window', async () => {
            vi.useFakeTimers();
            const first = await createRefreshToken('uid-1');
            const rotated = await rotateRefreshToken(first.token);
            if (!rotated.ok) throw new Error('unreachable');

            vi.advanceTimersByTime(60_000); // > 30s grace

            await expect(rotateRefreshToken(first.token)).resolves.toEqual({
                ok: false,
                reason: 'reused',
            });

            // Both the replayed token and its live successor are gone: we
            // cannot tell attacker from victim, so neither keeps the session.
            expect(storedDoc(first.token)).toBeUndefined();
            expect(storedDoc(rotated.next.token)).toBeUndefined();
            await expect(rotateRefreshToken(rotated.next.token)).resolves.toEqual({
                ok: false,
                reason: 'unknown',
            });
        });

        it('does not walk the grace window forward on repeated reuse', async () => {
            // The window is measured from the FIRST consumption. If each retry
            // reset it, a stolen token would stay usable indefinitely under a
            // steady trickle of requests.
            vi.useFakeTimers();
            const first = await createRefreshToken('uid-1');
            await rotateRefreshToken(first.token);

            vi.advanceTimersByTime(20_000);
            await expect(rotateRefreshToken(first.token)).resolves.toMatchObject({ ok: true });

            vi.advanceTimersByTime(20_000); // 40s total from first consumption
            await expect(rotateRefreshToken(first.token)).resolves.toEqual({
                ok: false,
                reason: 'reused',
            });
        });

        it('leaves other families untouched when one is revoked', async () => {
            vi.useFakeTimers();
            const compromised = await createRefreshToken('uid-1');
            const otherDevice = await createRefreshToken('uid-1');

            await rotateRefreshToken(compromised.token);
            vi.advanceTimersByTime(60_000);
            await rotateRefreshToken(compromised.token);

            // Signing out one device must not sign out the others.
            expect(storedDoc(otherDevice.token)).toBeDefined();
            await expect(rotateRefreshToken(otherDevice.token)).resolves.toMatchObject({ ok: true });
        });
    });
});

describe('revocation', () => {
    it('revokeRefreshFamily deletes every token in the family', async () => {
        const first = await createRefreshToken('uid-1');
        const rotated = await rotateRefreshToken(first.token);
        if (!rotated.ok) throw new Error('unreachable');

        await revokeRefreshFamily(first.familyId);

        expect(storedDoc(first.token)).toBeUndefined();
        expect(storedDoc(rotated.next.token)).toBeUndefined();
    });

    it('revokeRefreshTokenFamily kills the successor too, not just the presented token', async () => {
        // Revoking one link in the chain would leave its already-issued
        // successor live — a sign-out that does not sign anyone out.
        const first = await createRefreshToken('uid-1');
        const rotated = await rotateRefreshToken(first.token);
        if (!rotated.ok) throw new Error('unreachable');

        await revokeRefreshTokenFamily(rotated.next.token);

        expect(storedDoc(first.token)).toBeUndefined();
        expect(storedDoc(rotated.next.token)).toBeUndefined();
    });

    it('is a silent no-op for unknown or wrong-class tokens', async () => {
        await expect(revokeRefreshTokenFamily('vpr_never_existed')).resolves.toBeUndefined();
        await expect(revokeRefreshTokenFamily('vps_wrong_class')).resolves.toBeUndefined();
    });

    it('chunks deletes so a long-lived family stays under the 500-write batch cap', async () => {
        const familyId = 'big-family';
        for (let i = 0; i < 450; i++) {
            await createRefreshToken('uid-1', familyId);
        }

        await revokeRefreshFamily(familyId);

        expect(commitedBatches.length).toBeGreaterThan(1);
        for (const batch of commitedBatches) {
            expect(batch.length).toBeLessThanOrEqual(500);
        }
    });
});
