import { API_URL } from '@/config/app';
import { clearSession, getSessionToken, peekSession } from '@/auth/session-store';
import { ApiError } from './api-error';
import { unwrapEnvelope } from './envelope';

/**
 * HTTP client for the BFF (`apps/vox-pop-api`) — the single API origin for
 * every Vox Pop client. Serves `/api/v1/*` and fronts the Antiphony platform
 * (`api.antiphony.dev`) for canonical posts/replies/audio, while owning the
 * app-layer data the mobile app reads/writes: screening, voicemail routing,
 * inbox app-enrichment, notifications.
 *
 * (The telephony service has its own client — see `telephony-client.ts` — since
 * it's a different host with root-mounted paths.)
 *
 * ## The bearer, and why a 401 is still terminal
 *
 * The session JWT from `auth/session-store`, which is what every Vox Pop client
 * carries since collapse phase 3c.
 *
 * Renewal is **not** handled here, and that is deliberate. `getSessionToken()`
 * renews proactively when the access token is near expiry, single-flighted so a
 * resume-from-background burst spends one refresh token rather than five — see
 * that module. By the time a request reaches this file it is carrying the
 * freshest token obtainable.
 *
 * So a 401 remains terminal, for a better reason than before: it now means the
 * refresh path already ran and could not save the session (or the family is
 * revoked), so retrying the same token would just spend a second 401. Identity
 * phase 4 deleted a force-refresh retry from this spot; nothing has re-earned
 * its place.
 *
 * That also makes this module import-safe under vitest — no native auth
 * module in the graph — which is what the `*-wire.ts` splits
 * across `src/services/` exist to work around.
 */

const BASE = `${API_URL}/api/v1`;

/**
 * NOTE: there is deliberately no audio-proxy helper here.
 *
 * A `getAudioProxyUrl` used to live at this spot, wrapping embed URLs in
 * `GET /api/v1/audio?url=`. That endpoint belonged to core-api, which was
 * deleted in Stream 4 E2; the BFF only serves `/api/v1/audio/upload*`, so every
 * wrapped URL 404s. Antiphony's hydration already returns a signed, playable
 * URL in `embed.url` — play it directly, as apps/web and apps/embed do.
 */

async function handleResponse<T>(response: Response): Promise<T> {
    if (!response.ok) {
        const body = await response.text();
        let message: string;
        let code: string | undefined;
        try {
            const json = JSON.parse(body);
            // Error envelope: `{ success: false, error: { message }, requestId }`.
            // Pull from `error.message`; fall back to the raw body for non-envelope
            // failures (e.g., a load balancer returning text/html on a 502). The
            // `typeof === 'string'` guard mirrors `unwrapEnvelope` so a malformed
            // body can't smuggle a non-string into ApiError as `[object Object]`.
            const enveloped =
                json &&
                typeof json === 'object' &&
                json.error &&
                typeof json.error === 'object' &&
                typeof json.error.message === 'string'
                    ? json.error.message
                    : undefined;
            message = enveloped || `Request failed: ${response.status}`;
            // Same string guard as the message: only a real `error.code`
            // reaches callers that branch on it.
            if (json && typeof json === 'object' && json.error && typeof json.error.code === 'string') {
                code = json.error.code;
            }
        } catch {
            message = body || `Request failed: ${response.status}`;
        }
        throw new ApiError(message, response.status, code);
    }
    return response.json();
}

const REQUEST_TIMEOUT_MS = 20_000;

async function fetchWithTimeout(url: string, options: RequestInit): Promise<Response> {
    if (options.signal) {
        return fetch(url, options);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Drop the local session when the server says it is dead.
 *
 * Uses `peekSession()` (never `getSessionToken()`, which proactively renews)
 * and compares against `failedToken` so a stale in-flight 401 never wipes a
 * newer valid session.
 */
async function handleUnauthorized(failedToken: string | null): Promise<void> {
    if (!failedToken) return;
    if (peekSession()?.accessToken === failedToken) {
        await clearSession();
    }
}

/**
 * Core request function. Auto-prepends the versioned API base path.
 * Paths should be relative, e.g. '/prompts', '/users/me'.
 */
async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const token = await getSessionToken();
    const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const url = `${BASE}${path}`;

    const response = await fetchWithTimeout(url, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            ...authHeaders,
            ...options.headers,
        },
    });

    // No retry: see the module note. The session is cleared so `AuthProvider`
    // sees the sign-out and routes to /login, rather than every screen showing
    // its own 401 error state around an account nobody is signed into.
    if (response.status === 401) await handleUnauthorized(token);

    return handleResponse<T>(response);
}

/**
 * Centralized BFF API client for the mobile app.
 *
 * All paths are relative to /api/v1, e.g.:
 *   apiClient.get('/prompts')        → GET  /api/v1/prompts
 *   apiClient.post('/replies', body) → POST /api/v1/replies
 */
export const apiClient = {
    /** GET without auth headers — for public endpoints that don't require authentication. */
    async getPublic<T>(path: string): Promise<T> {
        const url = `${BASE}${path}`;
        const res = await fetch(url, {
            headers: { 'Content-Type': 'application/json' },
        });
        if (!res.ok) throw new Error(`API error: ${res.status}`);
        return res.json();
    },

    get<T>(path: string): Promise<T> {
        return request<T>(path, { method: 'GET' });
    },

    post<T>(path: string, body?: unknown): Promise<T> {
        return request<T>(path, {
            method: 'POST',
            body: body ? JSON.stringify(body) : undefined,
        });
    },

    patch<T>(path: string, body?: unknown): Promise<T> {
        return request<T>(path, {
            method: 'PATCH',
            body: body ? JSON.stringify(body) : undefined,
        });
    },

    put<T>(path: string, body?: unknown): Promise<T> {
        return request<T>(path, {
            method: 'PUT',
            body: body ? JSON.stringify(body) : undefined,
        });
    },

    delete<T>(path: string): Promise<T> {
        return request<T>(path, { method: 'DELETE' });
    },

    // ---- Envelope-aware variants ----
    //
    // For endpoints on the standard `{ success: true, data: T }` envelope.
    // Type parameter `T` is the SHAPE OF `.data`, not the full envelope.
    // See `./envelope.ts` for the unwrap rules.

    async getData<T>(path: string): Promise<T> {
        const body = await request<unknown>(path, { method: 'GET' });
        return unwrapEnvelope<T>(body);
    },

    /**
     * `headers` exists for the one header the BFF reads off a write:
     * `Idempotency-Key`. A retried `POST /prompts` after an ambiguous failure
     * has to carry the same key or it publishes a second prompt (see
     * `lib/create-prompt-flow.ts`). Note `request` spreads `options.headers`
     * LAST — so this is for extra headers, not for overriding `Authorization`.
     */
    async postData<T>(path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
        const raw = await request<unknown>(path, {
            method: 'POST',
            // `!= null` preserves valid falsy bodies (0, false, '') —
            // matches the web client convention.
            body: body != null ? JSON.stringify(body) : undefined,
            ...(headers ? { headers } : {}),
        });
        return unwrapEnvelope<T>(raw);
    },

    async patchData<T>(path: string, body?: unknown): Promise<T> {
        const raw = await request<unknown>(path, {
            method: 'PATCH',
            body: body != null ? JSON.stringify(body) : undefined,
        });
        return unwrapEnvelope<T>(raw);
    },

    async putData<T>(path: string, body?: unknown): Promise<T> {
        const raw = await request<unknown>(path, {
            method: 'PUT',
            // `!= null` matters more here than on the other verbs: the voicemail
            // default's body is `{ promptId: null }` to CLEAR a pin, and a
            // truthiness check would drop it and send an empty PUT.
            body: body != null ? JSON.stringify(body) : undefined,
        });
        return unwrapEnvelope<T>(raw);
    },

    async deleteData<T>(path: string): Promise<T> {
        const body = await request<unknown>(path, { method: 'DELETE' });
        return unwrapEnvelope<T>(body);
    },

    async postMultipart<T>(path: string, formData: FormData): Promise<T> {
        const token = await getSessionToken();
        const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
        const url = `${BASE}${path}`;

        const response = await fetchWithTimeout(url, {
            method: 'POST',
            headers: {
                ...authHeaders,
                // Do NOT set Content-Type — fetch sets it with the boundary for multipart
            },
            body: formData,
        });

        if (response.status === 401) await handleUnauthorized(token);

        return handleResponse<T>(response);
    },
};

export { ApiError };
