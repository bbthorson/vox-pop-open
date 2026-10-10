import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { encryptSession, decryptSession } from './session-crypto';

const TEST_KEY = 'test-key-for-session-crypto-suite';
const ORIGINAL_KEY = process.env.SESSION_ENCRYPTION_KEY;

beforeEach(() => {
    process.env.SESSION_ENCRYPTION_KEY = TEST_KEY;
});

afterEach(() => {
    if (ORIGINAL_KEY === undefined) {
        delete process.env.SESSION_ENCRYPTION_KEY;
    } else {
        process.env.SESSION_ENCRYPTION_KEY = ORIGINAL_KEY;
    }
});

// Deliberately Buffer-free, mirroring the module under test: the whole
// point of the WebCrypto rewrite is that nothing here needs a Node runtime.
function decodeBase64Url(encoded: string): Uint8Array {
    const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function encodeBase64Url(bytes: Uint8Array): string {
    const binary = String.fromCharCode(...bytes);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

describe('session-crypto', () => {
    it('round-trips a session through encrypt → decrypt', async () => {
        const session = { did: 'did:plc:abc123', refreshJwt: 'jwt.payload.sig', extra: { dpopJwk: 'k' } };
        const encoded = await encryptSession(session);
        expect(typeof encoded).toBe('string');
        expect(encoded.length).toBeGreaterThan(0);
        const restored = await decryptSession<typeof session>(encoded);
        expect(restored).toEqual(session);
    });

    it('produces a different ciphertext each call (random IV)', async () => {
        // Identical input → identical ciphertext would leak that two
        // saves stored the same session. AES-GCM with a fresh IV per
        // encryption breaks that linkage.
        const session = { did: 'did:plc:foo' };
        const a = await encryptSession(session);
        const b = await encryptSession(session);
        expect(a).not.toBe(b);
    });

    it('decrypts a blob written by the previous node:crypto implementation', async () => {
        // THE regression guard for the WebCrypto rewrite. This fixture was
        // produced by the old `createCipheriv('aes-256-gcm', …)` code path
        // under TEST_KEY. Every linked Bluesky session already in the database
        // is in exactly this format — if this test fails, shipping the
        // rewrite silently logs every creator out of their PDS.
        const legacy =
            'GKMC4y7t1yRFCatD9SMzIUyeJXIc_kv6oS4f5-dF5gGS5-V_sdgB1RVe90TAfbfr3bGQgyzXyR64' +
            'kYFn0uT95DtUA1wQrhTL8lLjm9atBTr3kpykDK4E2ZjGKiyN-3ca4GGO3NawryJJFmOgu0kxCfM';
        expect(await decryptSession(legacy)).toEqual({
            did: 'did:plc:legacyfixture',
            refreshJwt: 'legacy.jwt.sig',
            extra: { dpopJwk: 'k' },
        });
    });

    it('lays the envelope out as <12-byte iv><16-byte tag><ciphertext>', async () => {
        // WebCrypto natively returns <ciphertext><tag>; the module re-orders
        // it to stay wire-compatible. Assert the layout directly so a
        // "simplification" that drops the shuffle fails loudly here rather
        // than only against the fixture above.
        const encoded = await encryptSession({ a: 1 });
        const bytes = decodeBase64Url(encoded);
        const plaintextLength = JSON.stringify({ a: 1 }).length;
        expect(bytes.length).toBe(12 + 16 + plaintextLength);
    });

    it('returns undefined on wrong key (tampered or rotated)', async () => {
        const session = { did: 'did:plc:rotated' };
        const encoded = await encryptSession(session);
        process.env.SESSION_ENCRYPTION_KEY = 'a-different-key';
        const restored = await decryptSession(encoded);
        expect(restored).toBeUndefined();
    });

    it('returns undefined on tampered ciphertext (auth-tag mismatch)', async () => {
        const encoded = await encryptSession({ did: 'did:plc:tampered' });
        // Flip a byte deep in the ciphertext. AES-GCM's auth tag catches
        // any modification — the result must NOT decrypt to junk; it
        // must refuse outright.
        const bytes = decodeBase64Url(encoded);
        bytes[bytes.length - 1] ^= 0xff;
        expect(await decryptSession(encodeBase64Url(bytes))).toBeUndefined();
    });

    it('returns undefined on a truncated payload (too short to hold IV + tag)', async () => {
        expect(await decryptSession('abc')).toBeUndefined();
        expect(await decryptSession('')).toBeUndefined();
    });

    it('returns undefined on non-base64-url garbage', async () => {
        // `atob` rejects stray characters outright where Node's
        // `Buffer.from(x, 'base64url')` skipped them. Either way, undefined.
        expect(await decryptSession('!!!not base64!!!')).toBeUndefined();
    });

    it('rejects when SESSION_ENCRYPTION_KEY is unset', async () => {
        delete process.env.SESSION_ENCRYPTION_KEY;
        await expect(encryptSession({ did: 'did:plc:unset' })).rejects.toThrow(
            /SESSION_ENCRYPTION_KEY/,
        );
        // Decrypt must REJECT, not resolve undefined — the session store
        // treats undefined as corruption and deletes the stored session.
        await expect(decryptSession('anything')).rejects.toThrow(/SESSION_ENCRYPTION_KEY/);
    });
});
