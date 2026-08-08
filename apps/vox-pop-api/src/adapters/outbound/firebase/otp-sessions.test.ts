import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';

/**
 * In-memory stand-in for the `otp_sessions` collection. Keyed by document ID,
 * which is the token's SHA-256 — the tests assert on that directly, because
 * "the raw token is never stored" is the property that makes a Firestore export
 * useless to an attacker.
 */
const docs = new Map<string, Record<string, unknown>>();

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({
        collection: (name: string) => ({
            doc: (id: string) => ({
                id,
                get: async () => ({
                    id,
                    exists: docs.has(`${name}/${id}`),
                    data: () => docs.get(`${name}/${id}`),
                }),
                set: async (value: Record<string, unknown>) => {
                    // Model Firestore faithfully on the one detail that
                    // matters here: `Date`s written go in as Timestamps and
                    // come back out as Timestamps, so reads see `toMillis()`
                    // and never a `Date`.
                    docs.set(
                        `${name}/${id}`,
                        Object.fromEntries(
                            Object.entries(value).map(([k, v]) =>
                                v instanceof Date ? [k, { toMillis: () => v.getTime() }] : [k, v],
                            ),
                        ),
                    );
                },
                delete: async () => {
                    docs.delete(`${name}/${id}`);
                },
            }),
        }),
    }),
}));

const {
    createOtpSession,
    resolveOtpSession,
    revokeOtpSession,
    isOtpSessionToken,
    OTP_SESSION_TOKEN_PREFIX,
} = await import('./otp-sessions.js');

/** Mirror of the module's storage layout, for assertions. */
const storedDoc = (token: string) =>
    docs.get(`otp_sessions/${createHash('sha256').update(token).digest('hex')}`);

describe('otp-sessions', () => {
    beforeEach(() => docs.clear());

    it('mints a prefixed, high-entropy, non-JWT token', async () => {
        const { token } = await createOtpSession('uid-1');

        expect(token.startsWith(OTP_SESSION_TOKEN_PREFIX)).toBe(true);
        // 32 random bytes → 43 base64url chars, no padding.
        expect(token).toMatch(/^vps_[A-Za-z0-9_-]{43}$/);
        // Explicitly not three dot-separated segments: nothing downstream
        // should ever be tempted to parse a claim out of it again.
        expect(token.split('.')).toHaveLength(1);
    });

    it('mints a distinct token per call', async () => {
        const a = await createOtpSession('uid-1');
        const b = await createOtpSession('uid-1');
        expect(a.token).not.toBe(b.token);
    });

    it('stores only the digest — never the token itself', async () => {
        const { token } = await createOtpSession('uid-1');

        const stored = storedDoc(token);
        expect(stored).toBeDefined();
        expect(stored!.uid).toBe('uid-1');
        expect(JSON.stringify([...docs.keys(), stored])).not.toContain(token);
    });

    it('resolves a live session to its uid', async () => {
        const { token } = await createOtpSession('uid-1');
        expect(await resolveOtpSession(token)).toEqual({ uid: 'uid-1' });
    });

    it('rejects an expired session even if the TTL sweep has not run', async () => {
        const { token } = await createOtpSession('uid-1');
        const stored = storedDoc(token)!;
        // Firestore TTL deletes are best-effort and can lag up to 24h, so the
        // explicit check is what actually bounds the session's life.
        stored.expiresAt = { toMillis: () => Date.now() - 1 };

        expect(await resolveOtpSession(token)).toBeNull();
    });

    it('rejects an unknown token', async () => {
        expect(await resolveOtpSession('vps_not-a-real-token')).toBeNull();
    });

    it('rejects a token without the prefix without touching Firestore', async () => {
        // A Firebase ID token must never be resolved through this path.
        expect(await resolveOtpSession('eyJhbGciOiJSUzI1NiJ9.eyJ1aWQiOiJ2aWN0aW0ifQ.sig')).toBeNull();
        expect(isOtpSessionToken('eyJhbGciOiJSUzI1NiJ9.eyJ1aWQiOiJ2aWN0aW0ifQ.sig')).toBe(false);
    });

    it('rejects a session document with no usable uid', async () => {
        const { token } = await createOtpSession('uid-1');
        storedDoc(token)!.uid = 42;
        expect(await resolveOtpSession(token)).toBeNull();
    });

    it('revoke makes the session unresolvable, and is idempotent', async () => {
        const { token } = await createOtpSession('uid-1');

        await revokeOtpSession(token);
        expect(await resolveOtpSession(token)).toBeNull();
        await expect(revokeOtpSession(token)).resolves.toBeUndefined();
    });

    it('sets an expiry ~30 days out', async () => {
        const before = Date.now();
        const { expiresAt } = await createOtpSession('uid-1');
        const thirtyDays = 30 * 24 * 60 * 60 * 1000;

        expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + thirtyDays - 1000);
        expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + thirtyDays + 1000);
    });
});
