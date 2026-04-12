/**
 * Centralized API client for all /api/v1/ endpoints.
 * Handles JSON serialization, error parsing, and base path.
 *
 * Usage:
 *   import { api, ApiError } from '@/lib/api/client';
 *   const data = await api.get<UserProfile>('/users/me');
 *   const result = await api.post('/replies', { promptId, audioUrl });
 */

const BASE = '/api/v1';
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
