/**
 * Contact PII at rest: phone numbers and email addresses
 * (`specs/drafts/relationship-prompt-depth.md` § 11, `docs/security-log.md`
 * 2026-10-15).
 *
 * Each value is stored as two columns, never as plaintext:
 *
 * - a **blind index** (`*_hash`): `HMAC-SHA-256(indexKey, field ‖ value)`, for
 *   "which account owns this number?" and the one-number-one-identity unique
 *   index. Keyed, so a dump cannot be reversed by enumerating the ~10^10 phone
 *   numbers of a country, which an unkeyed hash can be in minutes.
 * - **authenticated ciphertext** (`*_ciphertext`): AES-256-GCM, for reading the
 *   value back (an SMS target, the masked label, the owner's own settings).
 *
 * Primitives are Web Crypto's (`crypto.subtle`), which workerd and Node both
 * provide; nothing here implements a cipher. What is ours is the scheme:
 *
 * - **Ciphertext format** `v1.<keyId>.<iv>.<ciphertext+tag>` (base64url). The key
 *   id lets keys rotate: new writes use the first key in `PII_ENCRYPTION_KEYS`,
 *   reads find theirs by id.
 * - **Associated data** binds a ciphertext to its column and row
 *   (`users.phone|<uid>`), so a ciphertext copied onto another user's row, or
 *   from the email column into the phone column, fails to decrypt instead of
 *   being read as theirs.
 * - **Domain separation** in the blind index: the field name is part of the
 *   HMAC input, so a phone hash can never equal an email hash.
 *
 * ## Keys
 *
 * Two Worker secrets, never in the database, a Neon branch or a committed file:
 *
 * - `PII_ENCRYPTION_KEYS`: `keyId:base64key[,keyId:base64key…]`, 32-byte keys,
 *   the first one current. Rotate by prepending a new key; old ones stay until
 *   every row is re-encrypted.
 * - `PII_BLIND_INDEX_KEY`: one base64 32-byte key. It cannot rotate without
 *   recomputing every hash, so treat it as permanent.
 *
 * Generate both with `scripts/generate-pii-keys.mjs`. Losing them loses every
 * stored number and email; keep a copy outside Cloudflare.
 *
 * Outside production (tests, `dev:stack`, a Neon branch run locally) a fixed,
 * public dev key pair is used when the secrets are unset. Production refuses
 * to run without real keys, and refuses the dev keys if someone pastes them in.
 *
 * ## What this does not protect against
 *
 * A compromised Worker (it holds the keys) or someone holding both the
 * database and the secrets. See § 11.2 of the spec.
 */

export type PiiField = 'users.phone' | 'users.email';

const FORMAT_VERSION = 'v1';
const IV_BYTES = 12;

/** Public by design: committed so local stacks and tests work. Never valid in production. */
const DEV_ENCRYPTION_KEYS = 'dev:ZGV2LW9ubHktcGlpLWtleS1kby1ub3QtdXNlLTAwMDA=';
const DEV_BLIND_INDEX_KEY = 'ZGV2LW9ubHktYmxpbmQtaW5kZXgta2V5LTAwMDAwMDA=';

interface KeyRing {
    current: { id: string; key: CryptoKey };
    byId: Map<string, CryptoKey>;
    indexKey: CryptoKey;
}

function isProduction(): boolean {
    return process.env.NODE_ENV === 'production' && process.env.VOXPOP_LOCAL_DEV !== 'true';
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

function bytesToBase64Url(bytes: Uint8Array): string {
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function keyBytes(name: string, encoded: string): Uint8Array<ArrayBuffer> {
    const bytes = base64ToBytes(encoded.trim());
    if (bytes.length !== 32) throw new Error(`${name}: each key must be 32 bytes (base64), got ${bytes.length}`);
    return bytes;
}

/** The configured secrets, or the dev pair outside production. */
function configuredSecrets(): { encryptionKeys: string; indexKey: string } {
    const encryptionKeys = process.env.PII_ENCRYPTION_KEYS?.trim() || '';
    const indexKey = process.env.PII_BLIND_INDEX_KEY?.trim() || '';
    if (isProduction()) {
        if (!encryptionKeys || !indexKey) {
            throw new Error(
                'PII_ENCRYPTION_KEYS and PII_BLIND_INDEX_KEY are required in production: phone numbers ' +
                    'and email addresses are only ever stored encrypted. Generate them with ' +
                    'apps/vox-pop-api/scripts/generate-pii-keys.mjs.',
            );
        }
        if (encryptionKeys.includes(DEV_ENCRYPTION_KEYS.split(':')[1]!) || indexKey === DEV_BLIND_INDEX_KEY) {
            throw new Error('The committed dev PII keys are public and must never be used in production.');
        }
    }
    return { encryptionKeys: encryptionKeys || DEV_ENCRYPTION_KEYS, indexKey: indexKey || DEV_BLIND_INDEX_KEY };
}

let cached: { source: string; ring: Promise<KeyRing> } | undefined;

/**
 * Import the keys once per isolate. Keyed on the secret strings so a test that
 * stubs different keys gets a fresh ring rather than the previous one.
 */
function keyRing(): Promise<KeyRing> {
    const { encryptionKeys, indexKey } = configuredSecrets();
    const source = `${encryptionKeys}|${indexKey}`;
    if (cached?.source === source) return cached.ring;

    const ring = (async (): Promise<KeyRing> => {
        const entries = encryptionKeys.split(',').map((entry) => {
            const sep = entry.indexOf(':');
            if (sep <= 0) throw new Error('PII_ENCRYPTION_KEYS entries must be keyId:base64key');
            return { id: entry.slice(0, sep).trim(), raw: keyBytes('PII_ENCRYPTION_KEYS', entry.slice(sep + 1)) };
        });
        const byId = new Map<string, CryptoKey>();
        for (const { id, raw } of entries) {
            if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`PII_ENCRYPTION_KEYS: invalid key id "${id}"`);
            if (byId.has(id)) throw new Error(`PII_ENCRYPTION_KEYS: duplicate key id "${id}"`);
            byId.set(id, await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']));
        }
        const first = entries[0]!;
        return {
            current: { id: first.id, key: byId.get(first.id)! },
            byId,
            indexKey: await crypto.subtle.importKey(
                'raw',
                keyBytes('PII_BLIND_INDEX_KEY', indexKey),
                { name: 'HMAC', hash: 'SHA-256' },
                false,
                ['sign'],
            ),
        };
    })();
    cached = { source, ring };
    // A bad configuration must not be cached as a rejected promise forever.
    ring.catch(() => {
        if (cached?.ring === ring) cached = undefined;
    });
    return ring;
}

/** Fail at startup rather than at the first sign-in when production keys are missing or bad. */
export async function assertPiiKeysConfigured(): Promise<void> {
    await keyRing();
}

/**
 * For `/health`: whether the keys load, and which key id new writes use. A
 * Worker has no startup hook to refuse to boot from, so a missing secret would
 * otherwise first show up as a 500 on someone's sign-in. Never includes key
 * material; the error messages above name variables, not values.
 */
export async function piiKeysHealth(): Promise<{ ok: true; currentKeyId: string } | { ok: false; error: string }> {
    try {
        return { ok: true, currentKeyId: (await keyRing()).current.id };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'PII keys failed to load' };
    }
}

const encoder = new TextEncoder();

function associatedData(field: PiiField, ownerId: string): Uint8Array<ArrayBuffer> {
    return encoder.encode(`${field}|${ownerId}`);
}

/** The form a value is indexed and stored in, so equal inputs hash equally. */
export function normalizePii(field: PiiField, value: string): string {
    const trimmed = value.trim();
    return field === 'users.email' ? trimmed.toLowerCase() : trimmed;
}

/** Keyed, deterministic lookup value for `field`. Base64url, 43 characters. */
export async function blindIndex(field: PiiField, value: string): Promise<string> {
    const { indexKey } = await keyRing();
    const mac = await crypto.subtle.sign('HMAC', indexKey, encoder.encode(`${field}\u0000${normalizePii(field, value)}`));
    return bytesToBase64Url(new Uint8Array(mac));
}

/** Encrypt `value` for `field` on the row owned by `ownerId`. */
export async function encryptPii(field: PiiField, ownerId: string, value: string): Promise<string> {
    const { current } = await keyRing();
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: associatedData(field, ownerId) },
        current.key,
        encoder.encode(normalizePii(field, value)),
    );
    return [FORMAT_VERSION, current.id, bytesToBase64Url(iv), bytesToBase64Url(new Uint8Array(ciphertext))].join('.');
}

/**
 * Decrypt a value written by `encryptPii` for the same field and owner.
 * Throws on a wrong owner, a wrong field, an unknown key or any tampering.
 */
export async function decryptPii(field: PiiField, ownerId: string, stored: string): Promise<string> {
    const parts = stored.split('.');
    if (parts.length !== 4 || parts[0] !== FORMAT_VERSION) throw new Error('Unrecognised PII ciphertext format');
    const [, keyId, iv, body] = parts as [string, string, string, string];
    const { byId } = await keyRing();
    const key = byId.get(keyId);
    if (!key) throw new Error(`No PII key with id "${keyId}" is configured`);
    const plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: base64ToBytes(iv), additionalData: associatedData(field, ownerId) },
        key,
        base64ToBytes(body),
    );
    return new TextDecoder().decode(plaintext);
}

/** Both columns for a value, or both null when there is none. */
export async function sealPii(
    field: PiiField,
    ownerId: string,
    value: string | null | undefined,
): Promise<{ hash: string | null; ciphertext: string | null }> {
    if (value === null || value === undefined || normalizePii(field, value) === '') {
        return { hash: null, ciphertext: null };
    }
    const [hash, ciphertext] = await Promise.all([blindIndex(field, value), encryptPii(field, ownerId, value)]);
    return { hash, ciphertext };
}

/** `decryptPii` for a nullable column. */
export async function openPii(field: PiiField, ownerId: string, stored: string | null): Promise<string | null> {
    return stored === null ? null : decryptPii(field, ownerId, stored);
}
