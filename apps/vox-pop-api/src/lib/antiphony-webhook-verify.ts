import { antiphonyBaseUrl } from './antiphony-client.js';
import { logger } from './logger.js';

/**
 * Pure-WebCrypto ES256 (P-256) verifier for Antiphony's DID-signed webhooks
 * (`X-Antiphony-Signature: es256=<base64url>`).
 *
 * Resolves Antiphony's `#atproto` Multikey from `${antiphonyBaseUrl()}/.well-known/did.json`
 * (or `ANTIPHONY_SERVICE_PUBLIC_KEY` if explicitly pinned in env/tests) and
 * caches the imported `CryptoKey` for 1 hour (with 24h stale tolerance).
 */

const SIGNATURE_FORMAT = /^es256=([A-Za-z0-9_-]+)$/;
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const P256_PUB_MULTICODEC_0 = 0x80;
const P256_PUB_MULTICODEC_1 = 0x24;
const KEY_FRESH_MS = 60 * 60 * 1000;
const KEY_STALE_MS = 24 * 60 * 60 * 1000;
const DID_FETCH_TIMEOUT_MS = 5_000;

const SPKI_P256_COMPRESSED_PREFIX = new Uint8Array([
    0x30, 0x39, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
    0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x22, 0x00,
]);

function decodeBase58Btc(multibase: string): Uint8Array | null {
    if (!multibase.startsWith('z') || multibase.length < 2) return null;
    const input = multibase.slice(1);
    const bytes: number[] = [0];
    for (let i = 0; i < input.length; i++) {
        const value = BASE58_ALPHABET.indexOf(input[i]);
        if (value === -1) return null;
        let carry = value;
        for (let j = 0; j < bytes.length; j++) {
            carry += bytes[j] * 58;
            bytes[j] = carry & 0xff;
            carry >>= 8;
        }
        while (carry > 0) {
            bytes.push(carry & 0xff);
            carry >>= 8;
        }
    }
    let leadingZeros = 0;
    while (leadingZeros < input.length && input[leadingZeros] === '1') leadingZeros++;
    const out = new Uint8Array(leadingZeros + bytes.length);
    for (let i = 0; i < bytes.length; i++) out[out.length - 1 - i] = bytes[i];
    return out;
}

function decodeBase64Url(segment: string): Uint8Array<ArrayBuffer> | null {
    if (!/^[A-Za-z0-9_-]+$/.test(segment)) return null;
    const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
    try {
        const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
        const out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
        return out;
    } catch {
        return null;
    }
}

export function extractAtprotoMultikey(doc: unknown): string | null {
    const methods = (doc as { verificationMethod?: unknown[] } | null)?.verificationMethod;
    if (!Array.isArray(methods)) return null;
    for (const entry of methods) {
        if (!entry || typeof entry !== 'object') continue;
        const vm = entry as { id?: unknown; publicKeyMultibase?: unknown };
        if (typeof vm.id !== 'string' || typeof vm.publicKeyMultibase !== 'string') continue;
        if (vm.id === '#atproto' || vm.id.endsWith('#atproto')) {
            return vm.publicKeyMultibase.startsWith('z') ? vm.publicKeyMultibase : null;
        }
    }
    return null;
}

export async function importP256Multikey(multikeyOrDidKey: string): Promise<CryptoKey | null> {
    const multibase = multikeyOrDidKey.startsWith('did:key:')
        ? multikeyOrDidKey.slice('did:key:'.length)
        : multikeyOrDidKey;
    const decoded = decodeBase58Btc(multibase);
    if (
        !decoded ||
        decoded.length !== 35 ||
        decoded[0] !== P256_PUB_MULTICODEC_0 ||
        decoded[1] !== P256_PUB_MULTICODEC_1
    ) {
        return null;
    }
    const point = decoded.subarray(2);
    if (point[0] !== 0x02 && point[0] !== 0x03) return null;

    const spki = new Uint8Array(SPKI_P256_COMPRESSED_PREFIX.length + point.length);
    spki.set(SPKI_P256_COMPRESSED_PREFIX, 0);
    spki.set(point, SPKI_P256_COMPRESSED_PREFIX.length);
    try {
        return await globalThis.crypto.subtle.importKey(
            'spki',
            spki,
            { name: 'ECDSA', namedCurve: 'P-256' },
            false,
            ['verify'],
        );
    } catch {
        return null;
    }
}

interface CachedKey {
    source: string;
    key: CryptoKey;
    resolvedAt: number;
}

let cachedKey: CachedKey | null = null;

export function resetAntiphonyWebhookKeyCache(): void {
    cachedKey = null;
}

export async function resolveAntiphonyWebhookPublicKey(
    fetchImpl: typeof fetch = fetch,
): Promise<CryptoKey | null> {
    const now = Date.now();
    const explicit = process.env.ANTIPHONY_SERVICE_PUBLIC_KEY?.trim();
    if (explicit) {
        if (cachedKey?.source === explicit) return cachedKey.key;
        const imported = await importP256Multikey(explicit);
        if (imported) cachedKey = { source: explicit, key: imported, resolvedAt: now };
        return imported;
    }

    const docUrl = `${antiphonyBaseUrl()}/.well-known/did.json`;
    if (cachedKey?.source === docUrl && now - cachedKey.resolvedAt < KEY_FRESH_MS) {
        return cachedKey.key;
    }

    try {
        const res = await fetchImpl(docUrl, {
            redirect: 'manual',
            signal: AbortSignal.timeout(DID_FETCH_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const multikey = extractAtprotoMultikey(await res.json());
        if (!multikey) throw new Error('missing #atproto verificationMethod');
        const imported = await importP256Multikey(multikey);
        if (!imported) throw new Error('invalid P-256 Multikey');
        cachedKey = { source: docUrl, key: imported, resolvedAt: now };
        return imported;
    } catch (err) {
        if (cachedKey?.source === docUrl && now - cachedKey.resolvedAt < KEY_STALE_MS) {
            logger.warn({ err, docUrl }, '[antiphony-webhook] DID doc fetch failed; using cached public key');
            return cachedKey.key;
        }
        logger.error({ err, docUrl }, '[antiphony-webhook] failed to resolve Antiphony #atproto public key');
        return null;
    }
}

export async function verifyAntiphonyWebhookEs256(opts: {
    publicKey: CryptoKey;
    rawBody: Uint8Array;
    signatureHeader: string | null | undefined;
}): Promise<boolean> {
    if (typeof opts.signatureHeader !== 'string') return false;
    const match = SIGNATURE_FORMAT.exec(opts.signatureHeader);
    if (!match) return false;
    const signature = decodeBase64Url(match[1]);
    if (!signature || signature.byteLength !== 64) return false;

    const data = new Uint8Array(opts.rawBody);
    try {
        return await globalThis.crypto.subtle.verify(
            { name: 'ECDSA', hash: 'SHA-256' },
            opts.publicKey,
            signature,
            data,
        );
    } catch {
        return false;
    }
}
