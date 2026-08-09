import auth from '@react-native-firebase/auth';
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
 */

const HOST = (process.env.EXPO_PUBLIC_API_URL || 'http://localhost:8091').replace(/\/$/, '');
const BASE = `${HOST}/api/v1`;

/**
 * NOTE: there is deliberately no audio-proxy helper here.
 *
 * A `getAudioProxyUrl` used to live at this spot, wrapping embed URLs in
 * `GET /api/v1/audio?url=`. That endpoint belonged to core-api, which was
 * deleted in Stream 4 E2; the BFF only serves `/api/v1/audio/upload*`, so every
 * wrapped URL 404s. Antiphony's hydration already returns a signed, playable
 * URL in `embed.url` — play it directly, as apps/web and apps/embed do.
 */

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
        } catch {
            message = body || `Request failed: ${response.status}`;
        }
        throw new ApiError(message, response.status);
    }
    return response.json();
}

/**
 * Core request function. Auto-prepends the versioned API base path.
 * Paths should be relative, e.g. '/prompts', '/users/me'.
 */
async function request<T>(path: string, options: RequestInit = {}, retry = true): Promise<T> {
    const authHeaders = await getAuthHeaders();
    const url = `${BASE}${path}`;

    const response = await fetch(url, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            ...authHeaders,
            ...options.headers,
        },
    });

    // Auto-retry once on 401 with a forced token refresh.
    // Capped at 1 retry to avoid hammering the server on revoked tokens.
    if (response.status === 401 && retry && auth().currentUser) {
        const freshToken = await auth().currentUser!.getIdToken(true);
        const retryResponse = await fetch(url, {
            ...options,
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${freshToken}`,
                ...options.headers,
            },
        });
        return handleResponse<T>(retryResponse);
    }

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
     * LAST, including on the 401-refresh retry — so this is for extra headers,
     * not for overriding `Authorization`.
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
        const authHeaders = await getAuthHeaders();
        const url = `${BASE}${path}`;

        const response = await fetch(url, {
            method: 'POST',
            headers: {
                ...authHeaders,
                // Do NOT set Content-Type — fetch sets it with the boundary for multipart
            },
            body: formData,
        });

        if (response.status === 401 && auth().currentUser) {
            const freshToken = await auth().currentUser!.getIdToken(true);
            const retryResponse = await fetch(url, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${freshToken}`,
                },
                body: formData,
            });
            return handleResponse<T>(retryResponse);
        }

        return handleResponse<T>(response);
    },
};

export { ApiError };
