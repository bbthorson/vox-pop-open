/**
 * AES-256-GCM encryption helpers for AT Protocol DPoP sessions.
 *
 * The plaintext is a serialized `NodeSavedSession` — DPoP keypair +
 * refresh tokens. These let an attacker impersonate the user against
 * their PDS, so the session blob never leaves apps/web in plaintext.
 *
 * **Runtime.** Built on WebCrypto (`crypto.subtle`) and the global
 * `atob`/`btoa`/`TextEncoder`, with no `node:crypto` and no `Buffer`.
 * That is deliberate: this module is the only cryptographic code left
 * in apps/web's server path, and keeping it on web-standard primitives
 * means the AT Proto OAuth cluster can run on any runtime (Node, and
 * workerd should we ever host the dashboard on Cloudflare Workers)
 * without a compat shim. Node 22 exposes all four as globals, so this
 * is not a downgrade on the current host.
 *
 * **Key derivation.** `SESSION_ENCRYPTION_KEY` is treated as an opaque
 * secret (any length, any character set); we SHA-256 it to produce the
 * fixed-length 32-byte AES key. Operators can provide a hex string, a
 * base64 string, or just a passphrase — all yield a uniformly random
 * key after hashing. This lets the secret rotate without re-encoding
 * concerns.
 *
 * **Wire format** (base64-url, single string the BFF endpoint stores as
 * a ciphertext field):
 *
 *   <12-byte iv><16-byte authTag><ciphertext>
 *
 * Byte-for-byte identical to the previous `node:crypto` implementation —
 * blobs written by it still decrypt here, and vice versa. Do not
 * "simplify" this to WebCrypto's native layout: `crypto.subtle.encrypt`
 * returns `<ciphertext><authTag>` (tag appended), so encrypt splits the
 * trailing tag out and decrypt re-appends it. That shuffle IS the
 * compatibility guarantee — dropping it silently invalidates every
 * linked Bluesky session in the database.
 *
 * **No envelope versioning yet.** If we ever need to rotate the
 * algorithm, add a 1-byte version prefix before the IV. For now the
 * format is implicit — keep the constants local to this module so a
 * change here is the single point of update.
 */

const IV_LENGTH = 12; // GCM standard
const AUTH_TAG_LENGTH = 16;
const TAG_LENGTH_BITS = AUTH_TAG_LENGTH * 8;

// =============================================================================
// base64url (no Buffer)
// =============================================================================

/**
 * `btoa` takes a binary string, so bytes are fed through
 * `String.fromCharCode` in chunks — spreading a whole multi-KB session
 * blob as arguments would risk a call-stack overflow on large inputs.
 */
function toBase64Url(bytes: Uint8Array): string {
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Throws on input that isn't valid base64url — `atob` rejects stray
 * characters where Node's `Buffer.from(x, 'base64url')` silently
 * skipped them. Callers decrypt inside a try/catch, so garbage input
 * still surfaces as `undefined` rather than an exception; the stricter
 * decode just rejects it a step earlier.
 */
function fromBase64Url(encoded: string): Uint8Array {
    const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

// =============================================================================
// Key derivation
// =============================================================================

/**
 * Imported `CryptoKey`s cached by secret value. `importKey` is cheap but
 * not free, and this runs on every session read/write during an OAuth
 * refresh. Keyed on the secret itself so a rotated
 * `SESSION_ENCRYPTION_KEY` derives a fresh key rather than serving a
 * stale one — which is also what makes the rotation test meaningful.
 */
const keyCache = new Map<string, Promise<CryptoKey>>();

function deriveKey(): Promise<CryptoKey> {
    const secret = process.env.SESSION_ENCRYPTION_KEY;
    if (!secret) {
        throw new Error('SESSION_ENCRYPTION_KEY must be set for AT Proto session encryption');
    }
    const cached = keyCache.get(secret);
    if (cached) return cached;

    // SHA-256 → uniform 32-byte AES-256 key from arbitrary-length input.
    const imported = crypto.subtle
        .digest('SHA-256', new TextEncoder().encode(secret))
        .then((digest) =>
            crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, [
                'encrypt',
                'decrypt',
            ]),
        );
    // Don't let a transient failure poison the cache for the process
    // lifetime — an entry that rejected is evicted so the next call retries.
    imported.catch(() => keyCache.delete(secret));
    keyCache.set(secret, imported);
    return imported;
}

// =============================================================================
// Public API
// =============================================================================

/**
 * Encrypt a JSON-serializable value (typically a `NodeSavedSession`)
 * into a base64-url string suitable for storage as a ciphertext field.
 */
export async function encryptSession(value: unknown): Promise<string> {
    const key = await deriveKey();
    const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
    const plaintext = new TextEncoder().encode(JSON.stringify(value));

    // WebCrypto returns <ciphertext><authTag>; our wire format is
    // <iv><authTag><ciphertext>. Split the trailing tag and re-lay it out.
    const sealed = new Uint8Array(
        await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv, tagLength: TAG_LENGTH_BITS },
            key,
            plaintext,
        ),
    );
    const authTag = sealed.subarray(sealed.length - AUTH_TAG_LENGTH);
    const ciphertext = sealed.subarray(0, sealed.length - AUTH_TAG_LENGTH);

    const out = new Uint8Array(IV_LENGTH + AUTH_TAG_LENGTH + ciphertext.length);
    out.set(iv, 0);
    out.set(authTag, IV_LENGTH);
    out.set(ciphertext, IV_LENGTH + AUTH_TAG_LENGTH);
    return toBase64Url(out);
}

/**
 * Decrypt a string previously produced by `encryptSession`. Resolves to
 * `undefined` on any decryption error (wrong key, tampered ciphertext,
 * malformed input) — the OAuth library treats a missing/invalid
 * session as "user must re-authenticate", which is the right behavior
 * for cryptographic failures too.
 *
 * **Config errors are not swallowed.** `deriveKey()` is called BEFORE
 * the try/catch — if `SESSION_ENCRYPTION_KEY` is missing or empty, the
 * returned promise REJECTS rather than resolving to `undefined`.
 * Reason: the session-store's `get` interprets `undefined` as a corrupt
 * session and triggers a best-effort delete. If a transient misconfig
 * made every decrypt return undefined, we'd erase every linked Bluesky
 * session in the database. A rejection surfaces as a 5xx the user can
 * retry; missing sessions don't.
 */
export async function decryptSession<T = unknown>(encoded: string): Promise<T | undefined> {
    const key = await deriveKey();
    try {
        const buf = fromBase64Url(encoded);
        if (buf.length < IV_LENGTH + AUTH_TAG_LENGTH + 1) {
            return undefined;
        }
        // Copied, not a `subarray` view: TS types `subarray` as
        // `Uint8Array<ArrayBufferLike>`, which no longer satisfies WebCrypto's
        // `BufferSource`. Twelve bytes — the copy is free.
        const iv = new Uint8Array(buf.subarray(0, IV_LENGTH));
        const authTag = buf.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
        const ciphertext = buf.subarray(IV_LENGTH + AUTH_TAG_LENGTH);

        // Re-append the tag: WebCrypto expects <ciphertext><authTag>.
        const sealed = new Uint8Array(ciphertext.length + AUTH_TAG_LENGTH);
        sealed.set(ciphertext, 0);
        sealed.set(authTag, ciphertext.length);

        const plaintext = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv, tagLength: TAG_LENGTH_BITS },
            key,
            sealed,
        );
        return JSON.parse(new TextDecoder().decode(plaintext)) as T;
    } catch {
        return undefined;
    }
}
