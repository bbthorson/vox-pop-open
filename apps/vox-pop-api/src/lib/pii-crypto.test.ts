import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
    assertPiiKeysConfigured,
    blindIndex,
    decryptPii,
    encryptPii,
    normalizePii,
    openPii,
    sealPii,
    type PiiField,
} from './pii-crypto.js';

/** Second field identifier used only to verify cross-field domain separation. */
const OTHER_FIELD = 'other.field' as PiiField;

/**
 * The at-rest scheme for phone numbers and emails. The primitives are Web
 * Crypto's; what is tested is the scheme around them: that a ciphertext only
 * opens for its own row and column, that lookups are deterministic and keyed,
 * that keys rotate, and that production cannot run on missing or public keys.
 */

const key = () => randomBytes(32).toString('base64');

describe('encryptPii / decryptPii', () => {
    it('round-trips, and never produces the same ciphertext twice', async () => {
        const a = await encryptPii('users.phone', 'u-1', '+15551234567');
        const b = await encryptPii('users.phone', 'u-1', '+15551234567');
        expect(a).not.toBe(b);
        expect(a).not.toContain('5551234567');
        expect(await decryptPii('users.phone', 'u-1', a)).toBe('+15551234567');
    });

    it('will not open a ciphertext for another row or another column', async () => {
        const stored = await encryptPii('users.phone', 'u-1', '+15551234567');
        await expect(decryptPii('users.phone', 'u-2', stored)).rejects.toThrow();
        await expect(decryptPii(OTHER_FIELD, 'u-1', stored)).rejects.toThrow();
    });

    it('rejects a tampered ciphertext', async () => {
        const stored = await encryptPii('users.phone', 'u-1', '+15551234567');
        const parts = stored.split('.');
        const body = parts[3]!;
        parts[3] = (body[0] === 'A' ? 'B' : 'A') + body.slice(1);
        await expect(decryptPii('users.phone', 'u-1', parts.join('.'))).rejects.toThrow();
        await expect(decryptPii('users.phone', 'u-1', 'not-a-ciphertext')).rejects.toThrow('format');
    });

    it('trims values before storing', async () => {
        const stored = await encryptPii('users.phone', 'u-1', '  +15551234567  ');
        expect(await decryptPii('users.phone', 'u-1', stored)).toBe('+15551234567');
        expect(normalizePii('users.phone', ' +15551234567 ')).toBe('+15551234567');
    });
});

describe('key rotation', () => {
    it('writes with the first key and still reads values written under an older one', async () => {
        const oldKey = key();
        vi.stubEnv('PII_ENCRYPTION_KEYS', `k1:${oldKey}`);
        const before = await encryptPii('users.phone', 'u-1', '+15551234567');
        expect(before.split('.')[1]).toBe('k1');

        vi.stubEnv('PII_ENCRYPTION_KEYS', `k2:${key()},k1:${oldKey}`);
        const after = await encryptPii('users.phone', 'u-1', '+15551234567');
        expect(after.split('.')[1]).toBe('k2');
        expect(await decryptPii('users.phone', 'u-1', before)).toBe('+15551234567');

        vi.stubEnv('PII_ENCRYPTION_KEYS', `k2:${key()}`);
        await expect(decryptPii('users.phone', 'u-1', before)).rejects.toThrow('No PII key with id "k1"');
    });
});

describe('blindIndex', () => {
    it('is deterministic, separates fields, and trims inputs', async () => {
        expect(await blindIndex('users.phone', '+15551234567')).toBe(await blindIndex('users.phone', '+15551234567'));
        expect(await blindIndex('users.phone', 'x')).not.toBe(await blindIndex(OTHER_FIELD, 'x'));
        expect(await blindIndex('users.phone', '+15551234567')).toBe(await blindIndex('users.phone', ' +15551234567 '));
    });

    it('is keyed: a different index key gives a different hash', async () => {
        const before = await blindIndex('users.phone', '+15551234567');
        vi.stubEnv('PII_BLIND_INDEX_KEY', key());
        expect(await blindIndex('users.phone', '+15551234567')).not.toBe(before);
    });
});

describe('sealPii / openPii', () => {
    it('treats absent and blank values as no value', async () => {
        expect(await sealPii('users.phone', 'u-1', undefined)).toEqual({ hash: null, ciphertext: null });
        expect(await sealPii('users.phone', 'u-1', '   ')).toEqual({ hash: null, ciphertext: null });
        expect(await openPii('users.phone', 'u-1', null)).toBeNull();
    });

    it('returns a matching pair', async () => {
        const sealed = await sealPii('users.phone', 'u-1', '+15551234567');
        expect(sealed.hash).toBe(await blindIndex('users.phone', '+15551234567'));
        expect(await openPii('users.phone', 'u-1', sealed.ciphertext)).toBe('+15551234567');
    });
});

describe('production keys', () => {
    it('refuses to run without keys', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('VOXPOP_LOCAL_DEV', '');
        vi.stubEnv('PII_ENCRYPTION_KEYS', '');
        vi.stubEnv('PII_BLIND_INDEX_KEY', '');
        await expect(assertPiiKeysConfigured()).rejects.toThrow('required in production');
    });

    it('refuses the committed dev keys', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('VOXPOP_LOCAL_DEV', '');
        vi.stubEnv('PII_ENCRYPTION_KEYS', 'dev:ZGV2LW9ubHktcGlpLWtleS1kby1ub3QtdXNlLTAwMDA=');
        vi.stubEnv('PII_BLIND_INDEX_KEY', key());
        await expect(assertPiiKeysConfigured()).rejects.toThrow('must never be used in production');
    });

    it('accepts real keys, and rejects a key of the wrong length', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('VOXPOP_LOCAL_DEV', '');
        vi.stubEnv('PII_ENCRYPTION_KEYS', `k1:${key()}`);
        vi.stubEnv('PII_BLIND_INDEX_KEY', key());
        await expect(assertPiiKeysConfigured()).resolves.toBeUndefined();

        vi.stubEnv('PII_BLIND_INDEX_KEY', randomBytes(16).toString('base64'));
        await expect(assertPiiKeysConfigured()).rejects.toThrow('32 bytes');
    });

    it('runs on the dev keys in local dev even with NODE_ENV=production', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('VOXPOP_LOCAL_DEV', 'true');
        vi.stubEnv('PII_ENCRYPTION_KEYS', '');
        vi.stubEnv('PII_BLIND_INDEX_KEY', '');
        await expect(assertPiiKeysConfigured()).resolves.toBeUndefined();
    });
});
