/**
 * Authenticated API client — wraps the generic `api` client with
 * automatic Bearer token attachment and 401 retry.
 *
 * Architecture:
 *   - `api` (client.ts) stays auth-agnostic — it's the future XRPC transport layer.
 *   - `authenticatedApi` composes `api` with a pluggable TokenProvider.
 *   - When migrating to DID-based auth, swap the TokenProvider — not the client.
 *
 * Usage:
 *   const { authenticatedApi } = useAuth();
 *   const data = await authenticatedApi.get<UserProfile>('/users/me');
 *   await authenticatedApi.post('/replies', { promptId, audioUrl });
 *
 * @see specs/auth-architecture.md "Client-Side Token Handling"
 */

import { api, ApiError } from './client';

/**
 * Pluggable token source — decoupled from Firebase.
 * Implement this interface to swap auth providers (e.g., DID credentials).
 */
export interface TokenProvider {
    getToken: (forceRefresh?: boolean) => Promise<string | null>;
}

function authHeaders(token: string): Record<string, string> {
    return { Authorization: `Bearer ${token}` };
}

/**
 * Creates an authenticated API client that mirrors the `api` interface
 * but automatically attaches Bearer tokens and retries on 401.
 */
export function createAuthenticatedApi(tokenProvider: TokenProvider) {
    async function getTokenOrThrow(forceRefresh = false): Promise<string> {
        const token = await tokenProvider.getToken(forceRefresh);
        if (!token) throw new ApiError(401, 'Not authenticated');
        return token;
    }

    /** Execute a request with auth, retrying once on 401 with a fresh token. */
    async function withAuth<T>(
        fn: (headers: Record<string, string>) => Promise<T>,
    ): Promise<T> {
        const token = await getTokenOrThrow();
        try {
            return await fn(authHeaders(token));
        } catch (err) {
            if (err instanceof ApiError && err.status === 401) {
                // Force-refresh the token and retry once
                const freshToken = await getTokenOrThrow(true);
                return fn(authHeaders(freshToken));
            }
            throw err;
        }
    }

    return {
        get: <T = unknown>(path: string, init?: RequestInit) =>
            withAuth<T>((headers) =>
                api.get<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
            ),

        post: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
            withAuth<T>((headers) =>
                api.post<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
            ),

        patch: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
            withAuth<T>((headers) =>
                api.patch<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
            ),

        delete: <T = unknown>(path: string, init?: RequestInit) =>
            withAuth<T>((headers) =>
                api.delete<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
            ),

        /**
         * Raw fetch with auth — for FormData uploads and custom requests.
         * Returns the raw Response (caller handles parsing).
         */
        raw: (path: string, init?: RequestInit) =>
            withAuth<Response>((headers) =>
                api.raw(path, {
                    ...init,
                    headers: { ...init?.headers as Record<string, string>, ...headers },
                }),
            ),

        /**
         * Get the current token directly — for cases that can't use the API client
         * (e.g., passing tokens via postMessage to popup windows).
         * Prefer using the API methods above; this is an escape hatch.
         */
        getToken: (forceRefresh?: boolean) => tokenProvider.getToken(forceRefresh),
    };
}

export type AuthenticatedApi = ReturnType<typeof createAuthenticatedApi>;
