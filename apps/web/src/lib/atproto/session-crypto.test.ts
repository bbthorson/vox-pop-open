import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { encryptSession, decryptSession } from './session-crypto';

const ORIGINAL_KEY = process.env.SESSION_ENCRYPTION_KEY;

beforeEach(() => {
    process.env.SESSION_ENCRYPTION_KEY = 'test-key-for-session-crypto-suite';
});

afterEach(() => {
    if (ORIGINAL_KEY === undefined) {
        delete process.env.SESSION_ENCRYPTION_KEY;
    } else {
        process.env.SESSION_ENCRYPTION_KEY = ORIGINAL_KEY;
    }
});

describe('session-crypto', () => {
    it('round-trips a session through encrypt → decrypt', () => {
        const session = { did: 'did:plc:abc123', refreshJwt: 'jwt.payload.sig', extra: { dpopJwk: 'k' } };
        const encoded = encryptSession(session);
        expect(typeof encoded).toBe('string');
        expect(encoded.length).toBeGreaterThan(0);
        const restored = decryptSession<typeof session>(encoded);
        expect(restored).toEqual(session);
    });

    it('produces a different ciphertext each call (random IV)', () => {
        // Identical input → identical ciphertext would leak that two
        // saves stored the same session. AES-GCM with a fresh IV per
        // encryption breaks that linkage.
        const session = { did: 'did:plc:foo' };
        const a = encryptSession(session);
        const b = encryptSession(session);
        expect(a).not.toBe(b);
    });

    it('returns undefined on wrong key (tampered or rotated)', () => {
        const session = { did: 'did:plc:rotated' };
        const encoded = encryptSession(session);
        process.env.SESSION_ENCRYPTION_KEY = 'a-different-key';
        const restored = decryptSession(encoded);
        expect(restored).toBeUndefined();
    });

    it('returns undefined on tampered ciphertext (auth-tag mismatch)', () => {
        const encoded = encryptSession({ did: 'did:plc:tampered' });
        // Flip a byte deep in the ciphertext. AES-GCM's auth tag catches
        // any modification — the result must NOT decrypt to junk; it
        // must refuse outright.
        const bytes = Buffer.from(encoded, 'base64url');
        bytes[bytes.length - 1] ^= 0xff;
        const tampered = bytes.toString('base64url');
        expect(decryptSession(tampered)).toBeUndefined();
    });

    it('returns undefined on a truncated payload (too short to hold IV + tag)', () => {
        expect(decryptSession('abc')).toBeUndefined();
        expect(decryptSession('')).toBeUndefined();
    });

    it('returns undefined on non-base64-url garbage', () => {
        // Decode tolerates `!` etc. but produces bytes that fail
        // auth-tag verification. Either way, undefined.
        expect(decryptSession('!!!not base64!!!')).toBeUndefined();
    });

    it('throws when SESSION_ENCRYPTION_KEY is unset', () => {
        delete process.env.SESSION_ENCRYPTION_KEY;
        expect(() => encryptSession({ did: 'did:plc:unset' })).toThrow(/SESSION_ENCRYPTION_KEY/);
    });
});
