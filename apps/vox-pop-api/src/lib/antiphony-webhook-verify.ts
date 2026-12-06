import { extractAtprotoMultikey, importP256Multikey } from 'shared/types/webhooks';
import { antiphonyBaseUrl } from './antiphony-client.js';
import { logger } from './logger.js';

/**
 * Resolver and cache for Antiphony's `#atproto` P-256 public key used to verify
 * DID-signed webhooks (`X-Antiphony-Signature: es256=<base64url>`).
 *
 * Resolves Antiphony's `#atproto` Multikey from `${antiphonyBaseUrl()}/.well-known/did.json`
 * (or `ANTIPHONY_SERVICE_PUBLIC_KEY` if explicitly pinned in env/tests) and
 * caches the imported `CryptoKey` for 1 hour (with 24h stale tolerance).
 */

const KEY_FRESH_MS = 60 * 60 * 1000;
const KEY_STALE_MS = 24 * 60 * 60 * 1000;
const DID_FETCH_TIMEOUT_MS = 5_000;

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
