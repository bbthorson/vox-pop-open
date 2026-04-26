/**
 * Centralized API client for all /api/v1/ endpoints.
 * Handles JSON serialization, error parsing, and base path.
 *
 * Usage:
 *   import { api, ApiError } from '@/lib/api/client';
 *   const data = await api.get<UserProfile>('/users/me');
 *   const result = await api.post('/replies', { promptId, audioUrl });
 *
 * @see specs/client-caller-split.md (Option B phase 1) for the env-var-
 *      gated cross-origin transport.
 */

const BASE_PATH = '/api/v1';

/**
 * Resolve the API base URL for browser-side fetches.
 *
 * Phase 1 of the client-caller-split: when NEXT_PUBLIC_CORE_API_BASE_URL is
 * set (build-time inlined by Next.js), the browser bundle fetches
 * `/api/v1/*` cross-origin to the standalone core-api backend. When unset
 * (default), fetches use a relative path that resolves to the apps/web
 * origin — today's behavior, kept as a safe fallback.
 *
 * Server-side RSC traffic uses CORE_API_BASE_URL via serverProxy and is
 * unaffected by this resolution.
 *
 * Exported for unit tests; production code reads BASE below.
 */
export function resolveBase(
    coreApiBaseUrl: string | undefined = process.env.NEXT_PUBLIC_CORE_API_BASE_URL,
): string {
    return coreApiBaseUrl ? `${coreApiBaseUrl}${BASE_PATH}` : BASE_PATH;
}

const BASE = resolveBase();
const BASE_UNVERSIONED = '/api';

export class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
    }
}

async function request<T>(path: string, options?: RequestInit, base: string = BASE): Promise<T> {
    const headers: Record<string, string> = {};

    // Only set Content-Type for requests with a body
    if (options?.body && typeof options.body === 'string') {
        headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${base}${path}`, {
        ...options,
        headers: { ...headers, ...(options?.headers as Record<string, string>) },
    });

    if (!res.ok) {
        const error = await res.json().catch(() => ({ message: 'Request failed' }));
        throw new ApiError(res.status, error.message || `Request failed (${res.status})`);
    }

    // Handle 204 No Content
    if (res.status === 204) return undefined as T;

    return res.json();
}

export const api = {
    get: <T = unknown>(path: string, init?: RequestInit) =>
        request<T>(path, { ...init, method: 'GET' }),

    post: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
        request<T>(path, { ...init, method: 'POST', body: body != null ? JSON.stringify(body) : undefined }),

    patch: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
        request<T>(path, { ...init, method: 'PATCH', body: body != null ? JSON.stringify(body) : undefined }),

    delete: <T = unknown>(path: string, init?: RequestInit) =>
        request<T>(path, { ...init, method: 'DELETE' }),

    /**
     * For special cases (FormData uploads, custom headers) that need raw fetch
     * but still want the /api/v1 base path.
     */
    raw: (path: string, init?: RequestInit) =>
        fetch(`${BASE}${path}`, init),

    /**
     * For dev/internal routes under /api that don't use the /api/v1 prefix.
     * (e.g., dev-login, seed, e2e-login)
     */
    internal: {
        post: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
            request<T>(path, { ...init, method: 'POST', body: body != null ? JSON.stringify(body) : undefined }, BASE_UNVERSIONED),
        get: <T = unknown>(path: string, init?: RequestInit) =>
            request<T>(path, { ...init, method: 'GET' }, BASE_UNVERSIONED),
    },
};
