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
 *   const data = await authenticatedApi.getData<ProfileView>('/users/me');
 *   await authenticatedApi.postData('/replies', { parentPostId, embed });
 *
 * The default methods target the **Vox Pop BFF** (Stream 4 F7 H — before that
 * they went to core-api, and a caller who wanted the BFF had to reach for a
 * separate `.voxPop` namespace, now removed as one name too many for one base).
 * `.telephony` remains: that is genuinely another origin. `.relationships` is
 * gone — its routes moved onto the BFF under `/api/v1/people/*`, so CRM
 * notes/tags go through the default methods like every other BFF call.
 *
 * @see specs/auth-architecture.md "Client-Side Token Handling"
 */

import { api, telephonyApi, ApiError } from './client';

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

        put: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
            withAuth<T>((headers) =>
                api.put<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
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

        getData: <T = unknown>(path: string, init?: RequestInit & { schema?: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: unknown } } }) =>
            withAuth<T>((headers) =>
                api.getData<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
            ),

        postData: <T = unknown>(path: string, body?: unknown, init?: RequestInit & { schema?: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: unknown } } }) =>
            withAuth<T>((headers) =>
                api.postData<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
            ),

        patchData: <T = unknown>(path: string, body?: unknown, init?: RequestInit & { schema?: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: unknown } } }) =>
            withAuth<T>((headers) =>
                api.patchData<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
            ),

        putData: <T = unknown>(path: string, body?: unknown, init?: RequestInit & { schema?: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: unknown } } }) =>
            withAuth<T>((headers) =>
                api.putData<T>(path, body, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
            ),

        deleteData: <T = unknown>(path: string, init?: RequestInit & { schema?: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: unknown } } }) =>
            withAuth<T>((headers) =>
                api.deleteData<T>(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
            ),

        /**
         * A binary body as a `Blob`, with auth and the same 401 retry as the
         * JSON verbs (see `api.getBlob`). For routes whose success is bytes —
         * e.g. `GET /prompts/{id}/audio` for the share-video render.
         */
        getBlob: (path: string, init?: RequestInit) =>
            withAuth<Blob>((headers) =>
                api.getBlob(path, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } }),
            ),

        /**
         * Raw fetch with auth — for FormData uploads and custom requests.
         * Returns the raw Response (caller handles parsing).
         * Refreshes the token and retries once on 401 (when the body is replayable).
         */
        raw: async (path: string, init?: RequestInit): Promise<Response> => {
            const token = await getTokenOrThrow();
            const send = (t: string) =>
                api.raw(path, {
                    ...init,
                    headers: { ...(init?.headers as Record<string, string>), ...authHeaders(t) },
                });
            const res = await send(token);
            if (res.status === 401 && !(init?.body instanceof ReadableStream)) {
                const freshToken = await getTokenOrThrow(true);
                return send(freshToken);
            }
            return res;
        },

        /**
         * Get the current token directly — for cases that can't use the API client
         * (e.g., passing tokens via postMessage to popup windows).
         * Prefer using the API methods above; this is an escape hatch.
         */
        getToken: (forceRefresh?: boolean) => tokenProvider.getToken(forceRefresh),

        /**
         * Authenticated wrapper for the telephony service. Uses the same
         * token provider + 401-retry plumbing as the default methods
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

    };
}

export type AuthenticatedApi = ReturnType<typeof createAuthenticatedApi>;
