import auth from '@react-native-firebase/auth';
import { ApiError } from './api-client';
import { unwrapEnvelope } from './envelope';

/**
 * HTTP client for the apps/telephony tier-2 service.
 *
 * Why a separate client from `api-client.ts` (which targets core-api):
 *
 *   - **Different host.** Telephony lives on its own App Hosting backend
 *     (`EXPO_PUBLIC_TELEPHONY_URL`). PR-E3 stood up the service; PR-E4
 *     points clients at it directly instead of through apps/web's proxy.
 *   - **Different path shape.** Telephony's routes are mounted at the
 *     root (`/users/me/call-forwarding`, not `/api/v1/users/me/...`),
 *     so we don't auto-prepend `/api/v1` here.
 *
 * The auth + 401-retry plumbing is duplicated from `api-client.ts`
 * intentionally — it's ~25 lines, and consolidating into a shared
 * `authedFetch` helper isn't worth the broader refactor surface in
 * PR-E4. If a third per-service client appears, factor it then.
 */

// Strip trailing slash so paths like `/users/me/...` don't yield
// double-slash URLs against an env-configured host that ends in `/`.
const HOST = (process.env.EXPO_PUBLIC_TELEPHONY_URL || 'http://localhost:8081').replace(/\/$/, '');

// Bound mobile requests so a wedged telephony backend doesn't hang the
// React Query indefinitely on a flaky connection. Mirrors apps/web's
// retired `PROXY_TIMEOUT_MS` and the core-api-fetch helper.
const FETCH_TIMEOUT_MS = 15_000;

async function getAuthHeaders(): Promise<Record<string, string>> {
    const user = auth().currentUser;
    if (!user) return {};
    const token = await user.getIdToken();
    return { Authorization: `Bearer ${token}` };
}

async function handleResponse<T>(response: Response): Promise<T> {
    if (!response.ok) {
        const body = await response.text();
        let message: string;
        try {
            const json = JSON.parse(body);
            message = json.message || json.error || `Request failed: ${response.status}`;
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

async function request<T>(path: string, options: RequestInit = {}, retry = true): Promise<T> {
    const authHeaders = await getAuthHeaders();
    const url = `${HOST}${path}`;

    // AbortController bound to a shared timer so a wedged upstream can't
    // hold the request open forever. Cleared on either success or failure
    // so it never lingers as an unref'd handle.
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

    // Same auto-retry-on-401 pattern as api-client.ts. Use a fresh
    // controller + timer for the retry so its budget is independent of
    // the first attempt's.
    if (response.status === 401 && retry && auth().currentUser) {
        const freshToken = await auth().currentUser!.getIdToken(true);
        const retryController = new AbortController();
        const retryTimer = setTimeout(() => retryController.abort(), FETCH_TIMEOUT_MS);
        try {
            const retryResponse = await fetch(url, {
                ...options,
                signal: retryController.signal,
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${freshToken}`,
                    ...options.headers,
                },
            });
            return handleResponse<T>(retryResponse);
        } finally {
            clearTimeout(retryTimer);
        }
    }

    return handleResponse<T>(response);
}

/**
 * Centralized telephony-service API client for the mobile app.
 *
 * All paths are relative to the telephony root, e.g.:
 *   telephonyClient.get('/users/me/call-forwarding') → GET <HOST>/users/me/call-forwarding
 *   telephonyClient.post('/users/me/call-forwarding/verify') → POST <HOST>/users/me/call-forwarding/verify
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

    // ---- Envelope-aware variants ---- (see `apiClient.getData` etc.)

    async getData<T>(path: string): Promise<T> {
        const body = await request<unknown>(path, { method: 'GET' });
        return unwrapEnvelope<T>(body);
    },

    async postData<T>(path: string, body?: unknown): Promise<T> {
        const raw = await request<unknown>(path, {
            method: 'POST',
            // `!= null` preserves valid falsy bodies (0, false, '') —
            // matches the web client convention.
            body: body != null ? JSON.stringify(body) : undefined,
        });
        return unwrapEnvelope<T>(raw);
    },

    async deleteData<T>(path: string): Promise<T> {
        const body = await request<unknown>(path, { method: 'DELETE' });
        return unwrapEnvelope<T>(body);
    },
};
