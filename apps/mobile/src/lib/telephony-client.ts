import { clearSession, getSessionToken, peekSession } from '@/auth/session-store';
import { ApiError } from './api-client';
import { unwrapEnvelope } from './envelope';

/**
 * HTTP client for the apps/telephony tier-2 service.
 *
 * Why a separate client from `api-client.ts` (which targets the BFF):
 *
 *   - **Different host.** Telephony lives on its own App Hosting backend
 *     (`EXPO_PUBLIC_TELEPHONY_URL`). Mobile hits it directly for the
 *     forwarding-setup UX (Phase 1).
 *   - **Different path shape.** Telephony's routes are mounted at the root
 *     (`/users/me/call-forwarding`, not `/api/v1/users/me/...`), so we don't
 *     auto-prepend `/api/v1` here.
 *
 * The auth plumbing is duplicated from `api-client.ts` intentionally — it's a
 * dozen lines, and consolidating into a shared `authedFetch` isn't worth the
 * refactor surface. If a third per-service client appears (e.g. a direct
 * relationships-service client), factor it then.
 *
 * Both clients carry the same credential: the session JWT from
 * `auth/session-store`, which telephony's own `requireAuth` verifies through the
 * BFF. Credential-collapse phase 3c replaced the opaque `vps_` token that was
 * carried here before it. Renewal is
 * the store's job, not either client's — `getSessionToken()` renews before
 * handing back a token that is about to expire, single-flighted so a resume
 * burst spends one refresh token.
 */

const isDevBuild = typeof __DEV__ !== 'undefined' ? __DEV__ : process.env.NODE_ENV !== 'production';

// Strip trailing slash so paths like `/users/me/...` don't yield double-slash
// URLs against an env-configured host that ends in `/`.
const HOST = (
    process.env.EXPO_PUBLIC_TELEPHONY_URL || (isDevBuild ? 'http://localhost:8092' : '')
).replace(/\/$/, '');

// Bound mobile requests so a wedged telephony backend doesn't hang React Query
// indefinitely on a flaky connection.
const FETCH_TIMEOUT_MS = 15_000;

async function handleResponse<T>(response: Response): Promise<T> {
    if (!response.ok) {
        const body = await response.text();
        let message: string;
        try {
            const json = JSON.parse(body);
            const nested =
                typeof json?.error === 'object' && json.error !== null && typeof json.error.message === 'string'
                    ? json.error.message
                    : typeof json?.error === 'string'
                        ? json.error
                        : undefined;
            message =
                (typeof json?.message === 'string' ? json.message : undefined) ||
                nested ||
                `Request failed: ${response.status}`;
        } catch {
            message = body || `Request failed: ${response.status}`;
        }
        throw new ApiError(message, response.status);
    }
    if (response.status === 204) {
        return null as T;
    }
    return response.json();
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
    if (!HOST) {
        throw new ApiError('Telephony service URL is not configured', 503);
    }
    const token = await getSessionToken();
    const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const url = `${HOST}${path}`;

    // AbortController bound to a shared timer so a wedged upstream can't hold the
    // request open forever. Cleared on success or failure so it never lingers.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    let response: Response;
    try {
        response = await fetch(url, {
            ...options,
            signal: controller.signal,
            headers: {
                'Content-Type': 'application/json',
                ...authHeaders,
                ...options.headers,
            },
        });
    } finally {
        clearTimeout(timer);
    }

    // Same 401 handling as api-client.ts: compare against the failed token
    // using peekSession() (never getSessionToken(), which proactively renews).
    if (response.status === 401 && token && peekSession()?.accessToken === token) {
        await clearSession();
    }

    return handleResponse<T>(response);
}

/**
 * Centralized telephony-service API client for the mobile app.
 *
 * All paths are relative to the telephony root, e.g.:
 *   telephonyClient.get('/users/me/call-forwarding')
 *   telephonyClient.post('/users/me/call-forwarding/verify')
 */
export const telephonyClient = {
    get<T>(path: string): Promise<T> {
        return request<T>(path, { method: 'GET' });
    },

    post<T>(path: string, body?: unknown): Promise<T> {
        return request<T>(path, {
            method: 'POST',
            body: body ? JSON.stringify(body) : undefined,
        });
    },

    delete<T>(path: string): Promise<T> {
        return request<T>(path, { method: 'DELETE' });
    },

    // ---- Envelope-aware variants ----

    async getData<T>(path: string): Promise<T> {
        const body = await request<unknown>(path, { method: 'GET' });
        return unwrapEnvelope<T>(body);
    },

    async postData<T>(path: string, body?: unknown): Promise<T> {
        const raw = await request<unknown>(path, {
            method: 'POST',
            body: body != null ? JSON.stringify(body) : undefined,
        });
        return unwrapEnvelope<T>(raw);
    },

    async deleteData<T>(path: string): Promise<T> {
        const body = await request<unknown>(path, { method: 'DELETE' });
        return unwrapEnvelope<T>(body);
    },
};
