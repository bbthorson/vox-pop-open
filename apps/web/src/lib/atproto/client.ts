import { NodeOAuthClient, type NodeSavedState, type NodeSavedStateStore, type NodeSavedSession, type NodeSavedSessionStore } from '@atproto/oauth-client-node';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import logger from '@vox-pop/web-api/logger';
import { encryptSession, decryptSession } from './session-crypto';

// =============================================================================
// HTTP-backed StateStore via core-api system endpoint
// =============================================================================
//
// PR-F3b stage 2: replaces the previous `firebase-admin`-backed Firestore
// adapter with a thin HTTP client to `/api/v1/system/atproto-state/:key`
// on core-api. Lets apps/web drop `firebase-admin` from its dependency
// tree. TTL enforcement + the actual Firestore writes happen on the
// remote; this side is plain `fetch`.
//
// The state values are crypto material (DPoP keypair + PKCE verifier),
// so the system-auth bearer is required: the endpoint is closed to end
// users and only callable by sibling services in the trust circle.
//
// Failure handling: this is NOT in the request hot path (one OAuth
// flow per minutes), so we accept a hard failure mode. A transport
// error throws — the OAuth library treats that as flow termination,
// the user sees an error in the auth page, retries succeed. No need
// for a fail-open circuit breaker (unlike rate-limit, which sits on
// every request).

const STATE_ENDPOINT_PATH = '/api/v1/system/atproto-state';

/**
 * Per-request timeout for state-store calls. 5s is generous for a
 * Firestore round-trip (typical p99 50-500ms) while keeping a hung
 * core-api from blocking the OAuth flow indefinitely — the OAuth
 * library treats a thrown error as flow termination, the user retries.
 */
const STATE_FETCH_TIMEOUT_MS = 5_000;

/**
 * Base URL for the AT Proto OAuth state/session stores. These endpoints
 * moved off the retiring core-api onto the Vox Pop BFF (Stream 4 F7), so
 * we prefer `VOXPOP_API_BASE_URL` and fall back to `CORE_API_BASE_URL`
 * only for a transitional deploy where the BFF var isn't set yet.
 */
function atprotoStoreBase(): string {
    const base = process.env.VOXPOP_API_BASE_URL ?? process.env.CORE_API_BASE_URL;
    if (!base) {
        throw new Error(
            'VOXPOP_API_BASE_URL (or CORE_API_BASE_URL) must be set for AT Proto OAuth storage',
        );
    }
    return base.replace(/\/$/, '');
}

function stateUrl(key: string): string {
    return `${atprotoStoreBase()}${STATE_ENDPOINT_PATH}/${encodeURIComponent(key)}`;
}

function systemAuthHeader(): { Authorization: string } {
    const token = process.env.SYSTEM_AUTH_TOKEN;
    if (!token) {
        throw new Error('SYSTEM_AUTH_TOKEN must be set for AT Proto OAuth state storage');
    }
    return { Authorization: `Bearer ${token}` };
}

function createHttpStateStore(): NodeSavedStateStore {
    return {
        async get(key: string) {
            const res = await fetch(stateUrl(key), {
                method: 'GET',
                headers: systemAuthHeader(),
                signal: AbortSignal.timeout(STATE_FETCH_TIMEOUT_MS),
            });
            if (res.status === 404) return undefined;
            if (!res.ok) {
                const body = await res.text().catch(() => '');
                logger.error({ status: res.status, body }, '[atproto] state GET failed');
                throw new Error(`AT Proto state GET failed: ${res.status}`);
            }
            const envelope = (await res.json()) as { success?: boolean; data?: { state?: NodeSavedState } };
            if (!envelope?.success || !envelope.data) {
                throw new Error('AT Proto state GET returned malformed envelope');
            }
            return envelope.data.state;
        },
        async set(key: string, value: NodeSavedState) {
            const res = await fetch(stateUrl(key), {
                method: 'PUT',
                headers: { ...systemAuthHeader(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ state: value }),
                signal: AbortSignal.timeout(STATE_FETCH_TIMEOUT_MS),
            });
            if (!res.ok) {
                const body = await res.text().catch(() => '');
                logger.error({ status: res.status, body }, '[atproto] state PUT failed');
                throw new Error(`AT Proto state PUT failed: ${res.status}`);
            }
        },
        async del(key: string) {
            const res = await fetch(stateUrl(key), {
                method: 'DELETE',
                headers: systemAuthHeader(),
                signal: AbortSignal.timeout(STATE_FETCH_TIMEOUT_MS),
            });
            if (!res.ok) {
                const body = await res.text().catch(() => '');
                logger.error({ status: res.status, body }, '[atproto] state DELETE failed');
                throw new Error(`AT Proto state DELETE failed: ${res.status}`);
            }
        },
    };
}

// =============================================================================
// HTTP-backed SessionStore via core-api system endpoint
// =============================================================================
//
// Mirrors the StateStore pattern above but stores per-DID DPoP sessions
// (long-lived; refreshed by the OAuth client). Plaintext sessions hold
// PDS-impersonation material, so apps/web encrypts client-side with
// `SESSION_ENCRYPTION_KEY` (AES-256-GCM) before PUTting. core-api never
// holds the encryption key and never sees plaintext.
//
// Without this persistent store, `getAtprotoOAuthClient().restore(did)`
// would return `undefined` after every process restart — the OAuth
// callback/login flow would then have no way to act on the user's PDS
// without forcing them to re-authorize. With it, the OAuth client
// transparently refreshes stale tokens via the saved refresh token.

const SESSION_ENDPOINT_PATH = '/api/v1/system/atproto-session';

function sessionUrl(key: string): string {
    return `${atprotoStoreBase()}${SESSION_ENDPOINT_PATH}/${encodeURIComponent(key)}`;
}

function createHttpSessionStore(): NodeSavedSessionStore {
    // Standalone `del` so the `get` corrupt-cleanup path doesn't go
    // through `this.del`. If the OAuth library destructures the store
    // methods (e.g. `const { get } = sessionStore`), `this` would be
    // undefined and the cleanup call would crash the get — turning a
    // graceful "treat as missing" path into a hard error.
    const del = async (key: string): Promise<void> => {
        const res = await fetch(sessionUrl(key), {
            method: 'DELETE',
            headers: systemAuthHeader(),
            signal: AbortSignal.timeout(STATE_FETCH_TIMEOUT_MS),
        });
        if (!res.ok) {
            const body = await res.text().catch(() => '');
            logger.error({ status: res.status, body }, '[atproto] session DELETE failed');
            throw new Error(`AT Proto session DELETE failed: ${res.status}`);
        }
    };

    return {
        async get(key: string) {
            const res = await fetch(sessionUrl(key), {
                method: 'GET',
                headers: systemAuthHeader(),
                signal: AbortSignal.timeout(STATE_FETCH_TIMEOUT_MS),
            });
            if (res.status === 404) return undefined;
            if (!res.ok) {
                const body = await res.text().catch(() => '');
                logger.error({ status: res.status, body }, '[atproto] session GET failed');
                throw new Error(`AT Proto session GET failed: ${res.status}`);
            }
            const envelope = (await res.json()) as { success?: boolean; data?: { ciphertext?: string } };
            const ciphertext = envelope?.data?.ciphertext;
            if (!envelope?.success || typeof ciphertext !== 'string') {
                throw new Error('AT Proto session GET returned malformed envelope');
            }
            const decrypted = decryptSession<NodeSavedSession>(ciphertext);
            if (!decrypted) {
                // Tampered or wrong-key ciphertext. Surface as "no
                // session" — the OAuth library will treat that the
                // same as a logged-out user, forcing re-auth. Also
                // best-effort delete the corrupt doc so we don't keep
                // failing on it. Use the closure-captured `del` so
                // this works even if the consumer destructured the
                // store methods.
                logger.warn({ key }, '[atproto] session decryption failed; treating as missing');
                del(key).catch(() => undefined);
                return undefined;
            }
            return decrypted;
        },
        async set(key: string, value: NodeSavedSession) {
            const ciphertext = encryptSession(value);
            const res = await fetch(sessionUrl(key), {
                method: 'PUT',
                headers: { ...systemAuthHeader(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ ciphertext }),
                signal: AbortSignal.timeout(STATE_FETCH_TIMEOUT_MS),
            });
            if (!res.ok) {
                const body = await res.text().catch(() => '');
                logger.error({ status: res.status, body }, '[atproto] session PUT failed');
                throw new Error(`AT Proto session PUT failed: ${res.status}`);
            }
        },
        del,
    };
}

// =============================================================================
// OAuth Client singleton
// =============================================================================

let _client: NodeOAuthClient | null = null;

export function getAtprotoOAuthClient(): NodeOAuthClient {
    if (_client) return _client;

    const baseUrl = APP_CONFIG.BASE_URL;
    const isLocalDev = baseUrl.includes('localhost') || baseUrl.includes('127.0.0.1');

    const clientMetadata = isLocalDev
        ? {
            // Loopback client for local development
            // AT Protocol spec allows http://127.0.0.1 without hosted metadata
            client_name: APP_CONFIG.NAME,
            client_id: `http://localhost?redirect_uri=${encodeURIComponent('http://127.0.0.1:3000/api/v1/atproto/callback')}&scope=${encodeURIComponent('atproto')}`,
            client_uri: 'http://127.0.0.1:3000',
            redirect_uris: ['http://127.0.0.1:3000/api/v1/atproto/callback'] as [string],
            scope: 'atproto',
            grant_types: ['authorization_code'] as ['authorization_code'],
            response_types: ['code'] as ['code'],
            token_endpoint_auth_method: 'none' as const,
            application_type: 'web' as const,
            dpop_bound_access_tokens: true,
        }
        : {
            // Production: client_id is the URL where client metadata is hosted
            client_name: APP_CONFIG.NAME,
            client_id: `${baseUrl}/api/v1/atproto/client-metadata.json`,
            client_uri: baseUrl,
            redirect_uris: [`${baseUrl}/api/v1/atproto/callback`] as [string],
            scope: 'atproto',
            grant_types: ['authorization_code'] as ['authorization_code'],
            response_types: ['code'] as ['code'],
            token_endpoint_auth_method: 'none' as const,
            application_type: 'web' as const,
            dpop_bound_access_tokens: true,
        };

    _client = new NodeOAuthClient({
        clientMetadata,
        stateStore: createHttpStateStore(),
        sessionStore: createHttpSessionStore(),
    });

    return _client;
}
