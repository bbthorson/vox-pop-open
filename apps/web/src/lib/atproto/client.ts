import { NodeOAuthClient, oauthRedirectUriSchema, type OAuthRedirectUri, type NodeSavedState, type NodeSavedStateStore, type NodeSavedSession, type NodeSavedSessionStore } from '@atproto/oauth-client-node';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import logger from '@vox-pop/bff-client/logger';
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
 * moved off core-api onto the Vox Pop BFF (Stream 4 F7); `VOXPOP_API_BASE_URL`
 * is the base, and required — the `CORE_API_BASE_URL` fallback was retired in
 * E2 with core-api.
 */
function atprotoStoreBase(): string {
    const base = process.env.VOXPOP_API_BASE_URL;
    if (!base) {
        throw new Error(
            'VOXPOP_API_BASE_URL must be set for AT Proto OAuth storage',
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
            const decrypted = await decryptSession<NodeSavedSession>(ciphertext);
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
            const ciphertext = await encryptSession(value);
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

/** Browser (cookie-handoff) callback path. `redirect_uris[0]` — the default. */
export const ATPROTO_CALLBACK_PATH = '/api/v1/atproto/callback';

/**
 * apps/mobile (one-time-code handoff) callback path.
 *
 * **Mobile gets its own redirect URI so the callback knows the client from the
 * request path alone, before any state decoding.** The shared route can only
 * learn it is serving mobile by decoding `appState`, which happens *after*
 * `client.callback()` — so any failure inside that call (an expired or already
 * consumed authorization session, the most likely real-world error) lands in a
 * catch block that cannot tell mobile from web, and redirects to an http(s)
 * page. A native in-app browser has no handler for that: `openAuthSessionAsync`
 * resolves only on the registered deep link or a manual dismiss, so the app
 * hangs on a spinner showing a web settings page. Splitting the path fixes that
 * structurally rather than with another catch block.
 */
export const ATPROTO_MOBILE_CALLBACK_PATH = '/api/v1/atproto/callback/mobile';

/**
 * Origin the loopback client registers its redirects on.
 *
 * The AT Protocol OAuth spec's development profile permits `http://localhost`
 * client IDs without hosted metadata, but the redirect targets must be literal
 * loopback IPs — `localhost` is not accepted there. Hence 127.0.0.1 even when
 * `APP_CONFIG.BASE_URL` says `localhost`.
 */
const LOOPBACK_ORIGIN = 'http://127.0.0.1:3000';

function isLoopbackBase(baseUrl: string): boolean {
    return baseUrl.includes('localhost') || baseUrl.includes('127.0.0.1');
}

/**
 * The two registered redirect URIs, browser first.
 *
 * Order is load-bearing: `client.authorize()` defaults to `redirect_uris[0]`
 * when no explicit `redirect_uri` is passed, so the browser flow keeps working
 * untouched and only the mobile caller has to opt in.
 *
 * Each URI is narrowed through the library's own `oauthRedirectUriSchema`
 * rather than cast: the OAuth types model a redirect URI as a template-literal
 * union (loopback IP, https, or a reverse-DNS custom scheme), and parsing is
 * what turns our runtime-built string into that type honestly. It also means a
 * malformed `BASE_URL` — plain `http://` on a non-loopback host, say — fails
 * loudly here instead of being rejected later by the PDS.
 */
export function atprotoRedirectUris(baseUrl: string): [OAuthRedirectUri, ...OAuthRedirectUri[]] {
    const origin = isLoopbackBase(baseUrl) ? LOOPBACK_ORIGIN : baseUrl;
    return [
        oauthRedirectUriSchema.parse(`${origin}${ATPROTO_CALLBACK_PATH}`),
        oauthRedirectUriSchema.parse(`${origin}${ATPROTO_MOBILE_CALLBACK_PATH}`),
    ];
}

/** The redirect URI apps/mobile authorizes against. */
export function atprotoMobileRedirectUri(): OAuthRedirectUri {
    return atprotoRedirectUris(APP_CONFIG.BASE_URL)[1];
}

/**
 * Build the OAuth client metadata.
 *
 * Exported so `/api/v1/atproto/client-metadata.json` serves exactly what the
 * client authorizes with — these were two independent literals before, which is
 * how `redirect_uris` drifts between what the PDS validates and what we send.
 */
export function buildAtprotoClientMetadata(baseUrl: string) {
    const redirectUris = atprotoRedirectUris(baseUrl);
    const shared = {
        client_name: APP_CONFIG.NAME,
        redirect_uris: redirectUris,
        scope: 'atproto',
        grant_types: ['authorization_code'] as ['authorization_code'],
        response_types: ['code'] as ['code'],
        token_endpoint_auth_method: 'none' as const,
        application_type: 'web' as const,
        dpop_bound_access_tokens: true,
    };

    if (isLoopbackBase(baseUrl)) {
        // Development profile: the client_id *is* the metadata. `redirect_uri`
        // repeats once per registered URI — the spec models it as a multi-valued
        // query parameter, not a JSON array.
        const encoded = redirectUris.map((uri) => `redirect_uri=${encodeURIComponent(uri)}`).join('&');
        return {
            ...shared,
            client_id: `http://localhost?${encoded}&scope=${encodeURIComponent('atproto')}`,
            client_uri: LOOPBACK_ORIGIN,
        };
    }

    // Production: client_id is the URL this metadata is hosted at.
    return {
        ...shared,
        client_id: `${baseUrl}${ATPROTO_CLIENT_METADATA_PATH}`,
        client_uri: baseUrl,
    };
}

/** Where the hosted metadata lives; doubles as the production `client_id`. */
export const ATPROTO_CLIENT_METADATA_PATH = '/api/v1/atproto/client-metadata.json';

export function getAtprotoOAuthClient(): NodeOAuthClient {
    if (_client) return _client;

    _client = new NodeOAuthClient({
        clientMetadata: buildAtprotoClientMetadata(APP_CONFIG.BASE_URL),
        stateStore: createHttpStateStore(),
        sessionStore: createHttpSessionStore(),
    });

    return _client;
}
