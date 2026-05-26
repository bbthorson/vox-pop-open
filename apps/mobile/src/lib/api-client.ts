import auth from '@react-native-firebase/auth';
import { unwrapEnvelope } from './envelope';

const HOST = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:3000';
const BASE = `${HOST}/api/v1`;

/**
 * Wraps a raw Firebase Storage URL through the core-api audio proxy
 * (`GET /api/v1/audio?url=...`), which 302s to a short-lived signed
 * URL. Mirrors the equivalent helpers in apps/web and apps/embed.
 *
 * Idempotent — passing an already-proxied URL returns it unchanged.
 * Defends against future call-site bugs where a proxy URL gets passed
 * back through. Caught one such bug in `handleShareAudio` during the
 * Phase 2 rollout (a manually-built proxy URL was being re-wrapped).
 *
 * Phase 2 of `specs/signed-url-migration.md` — every audio playback
 * site routes through this so the eventual `storage.rules` lockdown
 * doesn't break the AudioPlayer's `uri={...}` source on native.
 */
export function getAudioProxyUrl(audioUrl: string): string {
    if (audioUrl.includes('/api/v1/audio?url=')) return audioUrl;
    return `${BASE}/audio?url=${encodeURIComponent(audioUrl)}`;
}

async function getAuthHeaders(): Promise<Record<string, string>> {
    const user = auth().currentUser;
    if (!user) return {};
    const token = await user.getIdToken();
    return { Authorization: `Bearer ${token}` };
}

class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
    }
}

async function handleResponse<T>(response: Response): Promise<T> {
    if (!response.ok) {
        const body = await response.text();
        let message: string;
        try {
            const json = JSON.parse(body);
            // Phase 4 error envelope: `{ success: false, error: { message }, requestId }`.
            // Pull from `error.message`; fall back to the raw body for non-envelope
            // failures (e.g., upstream returning text/html on a load balancer 502).
            // `typeof message === 'string'` guard mirrors `unwrapEnvelope` — a
            // malformed body can't smuggle a non-string into ApiError where it'd
            // surface as `[object Object]`.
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
async function request<T>(
    path: string,
    options: RequestInit = {},
    retry = true,
): Promise<T> {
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
 * Centralized API client for the mobile app.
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

    delete<T>(path: string): Promise<T> {
        return request<T>(path, { method: 'DELETE' });
    },

    // ---- Envelope-aware variants ----
    //
    // For endpoints on the standard `{ success: true, data: T }` envelope.
    // Type parameter `T` is the SHAPE OF `.data`, not the full envelope.
    // See `./envelope.ts` for the unwrap rules. Migration target: every
    // envelope-shaped caller uses these instead of the raw verbs above.

    async getData<T>(path: string): Promise<T> {
        const body = await request<unknown>(path, { method: 'GET' });
        return unwrapEnvelope<T>(body);
    },

    async postData<T>(path: string, body?: unknown): Promise<T> {
        const raw = await request<unknown>(path, {
            method: 'POST',
            // `!= null` preserves valid falsy bodies (0, false, '') —
            // matches the web client convention. Truthiness check would
            // silently drop those.
            body: body != null ? JSON.stringify(body) : undefined,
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
