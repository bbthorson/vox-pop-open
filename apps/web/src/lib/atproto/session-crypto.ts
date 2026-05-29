import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';

/**
 * AES-256-GCM encryption helpers for AT Protocol DPoP sessions.
 *
 * The plaintext is a serialized `NodeSavedSession` — DPoP keypair +
 * refresh tokens. These let an attacker impersonate the user against
 * their PDS, so the session blob never leaves apps/web in plaintext.
 *
 * **Key derivation.** `SESSION_ENCRYPTION_KEY` is treated as an opaque
 * secret (any length, any character set); we SHA-256 it to produce the
 * fixed-length 32-byte AES key. Operators can provide a hex string, a
 * base64 string, or just a passphrase — all yield a uniformly random
 * key after hashing. This lets the secret rotate without re-encoding
 * concerns.
 *
 * **Wire format** (base64-url, single string the core-api endpoint
 * stores as a ciphertext field):
 *
 *   <12-byte iv><16-byte authTag><ciphertext>
 *
 * GCM auth-tag is APPENDED, not prepended — matches Node's
 * `cipher.getAuthTag()` extraction shape and avoids the more common
 * "tag length unknown to receiver" mistake.
 *
 * **No envelope versioning yet.** If we ever need to rotate the
 * algorithm, add a 1-byte version prefix before the IV. For now the
 * format is implicit — keep the constants local to this module so a
 * change here is the single point of update.
 */

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // GCM standard
const AUTH_TAG_LENGTH = 16;

function deriveKey(): Buffer {
    const secret = process.env.SESSION_ENCRYPTION_KEY;
    if (!secret) {
        throw new Error('SESSION_ENCRYPTION_KEY must be set for AT Proto session encryption');
    }
    // SHA-256 → uniform 32-byte AES-256 key from arbitrary-length input.
    return createHash('sha256').update(secret, 'utf8').digest();
}

/**
 * Encrypt a JSON-serializable value (typically a `NodeSavedSession`)
 * into a base64-url string suitable for storage as a ciphertext field.
 */
export function encryptSession(value: unknown): string {
    const key = deriveKey();
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return Buffer.concat([iv, authTag, ciphertext]).toString('base64url');
}

/**
 * Decrypt a string previously produced by `encryptSession`. Returns
 * `undefined` on any decryption error (wrong key, tampered ciphertext,
 * malformed input) — the OAuth library treats a missing/invalid
 * session as "user must re-authenticate", which is the right behavior
 * for cryptographic failures too.
 *
 * **Config errors are not swallowed.** `deriveKey()` is called BEFORE
 * the try/catch — if `SESSION_ENCRYPTION_KEY` is missing or empty, we
 * throw rather than return undefined. Reason: the session-store's
 * `get` interprets `undefined` as a corrupt session and triggers a
 * best-effort delete. If a transient misconfig made every decrypt
 * return undefined, we'd erase every linked Bluesky session in
 * Firestore. A thrown config error surfaces as a 5xx the user can
 * retry; missing sessions don't.
 */
export function decryptSession<T = unknown>(encoded: string): T | undefined {
    const key = deriveKey();
    try {
        const buf = Buffer.from(encoded, 'base64url');
        if (buf.length < IV_LENGTH + AUTH_TAG_LENGTH + 1) {
            return undefined;
        }
        const iv = buf.subarray(0, IV_LENGTH);
        const authTag = buf.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
        const ciphertext = buf.subarray(IV_LENGTH + AUTH_TAG_LENGTH);
        const decipher = createDecipheriv(ALGORITHM, key, iv);
        decipher.setAuthTag(authTag);
        const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        return JSON.parse(plaintext.toString('utf8')) as T;
    } catch {
        return undefined;
    }
}
