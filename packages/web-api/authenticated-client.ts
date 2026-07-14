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

import { api, telephonyApi, relationshipsApi, voxPopApi, ApiError } from './client';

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

        // ---- Envelope-aware variants ----
        //
        // Same auth + 401-retry as the verbs above, but the underlying
        // request unwraps the standard `{ success: true, data: T }`
        // envelope and returns `data` directly. The type parameter `T`
        // is the SHAPE OF `.data`, not the full envelope. See
        // `lib/api/envelope.ts` for the unwrap rules.
        //
        // Migration target: every envelope-shaped caller uses these
        // instead of the raw verbs above. The raw verbs stay for
        // intentional-raw endpoints and during the migration window.

        getData: <T = unknown>(path: string, init?: RequestInit) =>
            withAuth<T>((headers) =>
                api.getData<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
            ),

        postData: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
            withAuth<T>((headers) =>
                api.postData<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
            ),

        patchData: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
            withAuth<T>((headers) =>
                api.patchData<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
            ),

        deleteData: <T = unknown>(path: string, init?: RequestInit) =>
            withAuth<T>((headers) =>
                api.deleteData<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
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

        /**
         * Authenticated wrapper for the telephony service. Uses the same
         * token provider + 401-retry plumbing as the core-api methods
         * above; the only difference is the underlying `telephonyApi`
         * client targets telephony's host (and doesn't auto-prepend
         * `/api/v1`).
         *
         * Use this for browser-direct calls to apps/telephony from the
         * dashboard (call-forwarding setup + phone-lookup). PR-E4
         * retired the apps/web proxy that previously fronted these
         * paths; same-origin cookie auth no longer works here.
         */
        telephony: {
            get: <T = unknown>(path: string, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    telephonyApi.get<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            post: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    telephonyApi.post<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            delete: <T = unknown>(path: string, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    telephonyApi.delete<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            // ---- Envelope-aware variants for telephony ----

            getData: <T = unknown>(path: string, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    telephonyApi.getData<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            postData: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    telephonyApi.postData<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            deleteData: <T = unknown>(path: string, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    telephonyApi.deleteData<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),
        },

        /**
         * Authenticated wrapper for the relationships service (today's
         * `apps/relationships`). Same token provider + 401-retry plumbing as the
         * core-api and telephony methods; the underlying `relationshipsApi`
         * client targets the relationships host and does NOT auto-prepend
         * `/api/v1` (routes are root-mounted: `/people/:targetUid/notes`).
         *
         * Use this for browser-direct calls to the relationships service from
         * the dashboard (per-viewer CRM notes/tags). The notes write/read used
         * to live on core-api's `/api/v1/people/:handle/notes`; that surface
         * moved here, keyed on the target's immutable uid rather than handle.
         */
        relationships: {
            get: <T = unknown>(path: string, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    relationshipsApi.get<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            post: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    relationshipsApi.post<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            delete: <T = unknown>(path: string, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    relationshipsApi.delete<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            // ---- Envelope-aware variants for relationships ----

            getData: <T = unknown>(path: string, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    relationshipsApi.getData<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            postData: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    relationshipsApi.postData<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            deleteData: <T = unknown>(path: string, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    relationshipsApi.deleteData<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),
        },

        /**
         * Authenticated wrapper for the Vox Pop BFF (`apps/vox-pop-api`). Same
         * token provider + 401-retry plumbing as the other service wrappers;
         * the underlying `voxPopApi` client targets the BFF host and, unlike
         * telephony/relationships, DOES carry the `/api/v1` prefix — so paths
         * are prefix-relative (`/prompts`), matching the core-api `api` client.
         *
         * Use this for browser-direct writes/reads to the BFF from the
         * dashboard — starting with create-prompt (Stream 4 F3). Gated behind
         * `NEXT_PUBLIC_VOXPOP_API_BASE_URL` at call sites via
         * `isVoxPopBffConfigured()`.
         */
        voxPop: {
            get: <T = unknown>(path: string, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    voxPopApi.get<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            post: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    voxPopApi.post<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            patch: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    voxPopApi.patch<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            delete: <T = unknown>(path: string, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    voxPopApi.delete<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            // ---- Envelope-aware variants for the BFF ----

            getData: <T = unknown>(path: string, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    voxPopApi.getData<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            postData: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    voxPopApi.postData<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            patchData: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    voxPopApi.patchData<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            deleteData: <T = unknown>(path: string, init?: RequestInit) =>
                withAuth<T>((headers) =>
                    voxPopApi.deleteData<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),

            /**
             * Raw authenticated fetch — the multipart `POST /audio/upload` path
             * (`uploadAudioViaBff`). Returns the `Response`; the caller parses.
             */
            raw: (path: string, init?: RequestInit) =>
                withAuth<Response>((headers) =>
                    voxPopApi.raw(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
                ),
        },
    };
}

export type AuthenticatedApi = ReturnType<typeof createAuthenticatedApi>;
