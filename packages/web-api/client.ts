/**
 * Centralized browser API client for all `/api/v1/*` endpoints. Handles JSON
 * serialization, error parsing, and the base path.
 *
 * Usage:
 *   import { api, ApiError } from './client';
 *   const data = await api.getData<ProfileView>('/users/me');
 *   const result = await api.postData('/replies', { parentPostId, embed });
 *
 * **As of Stream 4 F7 H there is ONE base: the Vox Pop BFF** (`resolveBase`).
 * The `voxPopApi` client that used to sit beside this one is gone — it existed
 * only because `api` still pointed at core-api, so a caller that wanted the BFF
 * had to ask for it by name. Now that `api` IS the BFF, a second client with the
 * same base is just two names for one thing, and the `isVoxPopBffConfigured()`
 * gate that used to branch between them has nothing left to branch on.
 *
 * The two sibling services (`telephonyApi`, `relationshipsApi`) remain, because
 * they are genuinely different origins with root-mounted paths.
 */

import { unwrapEnvelope } from './envelope';

const BASE_PATH = '/api/v1';

/**
 * Resolve the API base URL for browser-side fetches — **the Vox Pop BFF**
 * (`apps/vox-pop-api`), as of Stream 4 F7 H.
 *
 * This used to resolve `NEXT_PUBLIC_CORE_API_BASE_URL`, which meant the browser
 * was calling core-api directly, in production, long after every server-side
 * read had moved. That was the last thing keeping the core-api backend alive —
 * the whole of Stream H is this one line and its consequences.
 *
 * The BFF deliberately mirrors core-api's `/api/v1` prefix, so the flip is a
 * base-URL swap and not a path rewrite: every existing `api.getData('/prompts')`
 * call site keeps its path.
 *
 * When the env var is unset, fetches fall back to a relative path (the app's own
 * origin). In prod it is always set; the fallback exists so a local dev server
 * with no BFF configured fails as an obvious 404 rather than pointing at some
 * other environment's API.
 *
 * Exported for unit tests; production code reads BASE below.
 */
export function resolveBase(
    voxPopApiBaseUrl: string | undefined = process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL,
): string {
    return voxPopApiBaseUrl ? `${voxPopApiBaseUrl}${BASE_PATH}` : BASE_PATH;
}

const BASE = resolveBase();
const BASE_UNVERSIONED = '/api';

/**
 * Resolve the telephony service's base URL for browser-side fetches.
 *
 * Mobile + dashboard browser callers hit telephony directly (no proxy)
 * post-PR-E4. Path shape on telephony does NOT use `/api/v1` — routes
 * are root-mounted (`/users/me/call-forwarding`, `/webhooks/sip`, etc.).
 *
 * If `NEXT_PUBLIC_TELEPHONY_BASE_URL` is unset, falls back to same-origin
 * (i.e. the apps/web origin) — primarily for local dev when telephony
 * isn't running. Production MUST set the env var.
 *
 * Exported for unit tests.
 */
export function resolveTelephonyBase(
    telephonyBaseUrl: string | undefined = process.env.NEXT_PUBLIC_TELEPHONY_BASE_URL,
): string {
    // Strip trailing slash so concatenation with root-mounted telephony
    // paths (`/users/me/...`) doesn't yield `//users/me/...`. Empty
    // string fallback resolves to same-origin (dev convenience).
    return (telephonyBaseUrl || '').replace(/\/$/, '');
}

const TELEPHONY_BASE = resolveTelephonyBase();

/**
 * Resolve the relationships service's base URL for browser-side fetches.
 *
 * The dashboard's People tab hits the relationships service (today's
 * `apps/relationships`) directly for per-viewer CRM state — notes/tags about a
 * person. Like telephony, its routes are root-mounted, NOT under `/api/v1`
 * (e.g. `/people/:targetUid/notes` resolves to
 * `https://relationships.example/people/:targetUid/notes`).
 *
 * If `NEXT_PUBLIC_RELATIONSHIPS_BASE_URL` is unset, falls back to
 * same-origin (apps/web) — primarily for local dev when the service isn't
 * running. Production MUST set the env var.
 *
 * Exported for unit tests.
 */
export function resolveRelationshipsBase(
    relationshipsBaseUrl: string | undefined = process.env.NEXT_PUBLIC_RELATIONSHIPS_BASE_URL,
): string {
    // Strip trailing slash so concatenation with root-mounted paths
    // (`/people/...`) doesn't yield `//people/...`. Empty-string fallback
    // resolves to same-origin (dev convenience).
    return (relationshipsBaseUrl || '').replace(/\/$/, '');
}

const RELATIONSHIPS_BASE = resolveRelationshipsBase();

/**
 * Paths that must always resolve to the app's OWN origin even though the rest of
 * the client fetches cross-origin to the BFF.
 *
 *   - `/auth/session`: the `__session` cookie that RSC's `verifySessionCookie()`
 *     reads is per-origin by browser design. Set from a cross-origin response it
 *     would be scoped to the BFF's origin, where this app's RSC could never read
 *     it. So the cookie mint stays same-origin, and the Next.js route behind it
 *     calls the BFF server-to-server (`ensureSessionCookie`, F7 G1).
 *   - the `/atproto/*` OAuth cluster (`authorize`, `authorize-login`, `callback`,
 *     `client-metadata.json`, `consume-token`): a DPoP-bound handshake held by
 *     the `@atproto/oauth-client-node` agent on THIS origin, with a callback URL
 *     registered per-PDS. There is no version of these that can live elsewhere.
 *
 *     `/atproto/disconnect` is deliberately NOT here: it's the one member of the
 *     cluster with no handshake in it — a plain write against the viewer's own
 *     profile — so it goes cross-origin to the BFF like everything else (F7 H).
 *
 * Match is exact-or-subpath on the path-only portion: `/auth/session`,
 * `/auth/session/foo`, and `/auth/session?refresh=true` all qualify;
 * `/auth/session-other` does not.
 *
 * Note: the IVR / call-forwarding paths used to live here (when apps/web
 * proxied them to telephony) — PR-E4 retires the proxy, so callers must
 * use `telephonyApi` below instead.
 */
const SAME_ORIGIN_PATHS = [
    '/auth/session',
    '/atproto/authorize',
    '/atproto/authorize-login',
    '/atproto/callback',
    '/atproto/client-metadata.json',
    '/atproto/consume-token',
] as const;

/**
 * Returns true if `path` belongs to the same-origin carve-out.
 *
 * Strips query strings and URL fragments before matching so that
 * `/auth/session?refresh=true` is correctly treated as `/auth/session`.
 *
 * Exported for unit tests.
 */
export function isSameOriginPath(path: string): boolean {
    const purePath = path.split(/[?#]/)[0];
    return SAME_ORIGIN_PATHS.some((p) => purePath === p || purePath.startsWith(`${p}/`));
}

function effectiveBase(path: string, base: string = BASE): string {
    return isSameOriginPath(path) ? BASE_PATH : base;
}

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

    const res = await fetch(`${effectiveBase(path, base)}${path}`, {
        ...options,
        headers: { ...headers, ...(options?.headers as Record<string, string>) },
    });

    if (!res.ok) {
        // Phase 4 error envelope: `{ success: false, error: { message, code? }, requestId }`.
        // `body.error.message` is the canonical field; the legacy top-level
        // `message` and the intermediate `error: <string>` shapes are gone
        // post-flip, so no fallback chain is needed. Defensive `typeof message
        // === 'string'` check matches `unwrapEnvelope` so a malformed body
        // (e.g. `{ error: { message: { ... } } }`) can't smuggle a non-string
        // value into the ApiError constructor and surface as `[object Object]`.
        const body = await res.json().catch(() => null);
        const message =
            (body &&
            typeof body === 'object' &&
            body.error &&
            typeof body.error === 'object' &&
            typeof body.error.message === 'string'
                ? body.error.message
                : undefined) ?? `Request failed (${res.status})`;
        throw new ApiError(res.status, message);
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

    // ---- Envelope-aware variants ----
    //
    // For endpoints on the standard `{ success: true, data: T }` envelope.
    // The verb-suffixed methods below fetch via `request<unknown>` and
    // unwrap the envelope, returning `data` directly. Migration target:
    // every envelope-shaped caller eventually uses these instead of the
    // raw verbs above. The raw verbs stay for intentional-raw endpoints
    // (RSS, audio redirects) and during the migration window.
    //
    // Type parameter `T` is the SHAPE OF .data, not the full envelope.

    getData: async <T>(path: string, init?: RequestInit): Promise<T> => {
        const body = await request<unknown>(path, { ...init, method: 'GET' });
        return unwrapEnvelope<T>(body);
    },

    postData: async <T>(path: string, body?: unknown, init?: RequestInit): Promise<T> => {
        const raw = await request<unknown>(path, {
            ...init,
            method: 'POST',
            body: body != null ? JSON.stringify(body) : undefined,
        });
        return unwrapEnvelope<T>(raw);
    },

    patchData: async <T>(path: string, body?: unknown, init?: RequestInit): Promise<T> => {
        const raw = await request<unknown>(path, {
            ...init,
            method: 'PATCH',
            body: body != null ? JSON.stringify(body) : undefined,
        });
        return unwrapEnvelope<T>(raw);
    },

    deleteData: async <T>(path: string, init?: RequestInit): Promise<T> => {
        const body = await request<unknown>(path, { ...init, method: 'DELETE' });
        return unwrapEnvelope<T>(body);
    },

    /**
     * For special cases (FormData uploads, custom headers) that need raw fetch
     * but still want the /api/v1 base path. Honors the same-origin carve-out
     * (e.g. /auth/session) so any future raw caller stays consistent with
     * `request()` above.
     */
    raw: (path: string, init?: RequestInit) =>
        fetch(`${effectiveBase(path)}${path}`, init),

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

/**
 * Telephony-service browser client. Used by the dashboard's
 * call-forwarding setup component to hit apps/telephony directly
 * (no apps/web proxy as of PR-E4). Paths are root-mounted on
 * telephony, NOT under `/api/v1` — e.g. `/users/me/call-forwarding`
 * resolves to `https://telephony.example/users/me/call-forwarding`.
 *
 * Auth: browser sends the Firebase ID token via the `useAuth()`
 * `authenticatedApi` wrapper at call sites. CORS preflight is handled
 * by telephony's `/users/me/*` middleware.
 *
 * If `NEXT_PUBLIC_TELEPHONY_BASE_URL` is unset (dev fallback), requests
 * resolve to same-origin which will 404 — set the env var, or run
 * telephony locally and point at it.
 */
export const telephonyApi = {
    get: <T = unknown>(path: string, init?: RequestInit) =>
        request<T>(path, { ...init, method: 'GET' }, TELEPHONY_BASE),

    post: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
        request<T>(
            path,
            { ...init, method: 'POST', body: body != null ? JSON.stringify(body) : undefined },
            TELEPHONY_BASE,
        ),

    delete: <T = unknown>(path: string, init?: RequestInit) =>
        request<T>(path, { ...init, method: 'DELETE' }, TELEPHONY_BASE),

    // ---- Envelope-aware variants ---- (see `api.getData` etc. above)

    getData: async <T>(path: string, init?: RequestInit): Promise<T> => {
        const body = await request<unknown>(path, { ...init, method: 'GET' }, TELEPHONY_BASE);
        return unwrapEnvelope<T>(body);
    },

    postData: async <T>(path: string, body?: unknown, init?: RequestInit): Promise<T> => {
        const raw = await request<unknown>(
            path,
            { ...init, method: 'POST', body: body != null ? JSON.stringify(body) : undefined },
            TELEPHONY_BASE,
        );
        return unwrapEnvelope<T>(raw);
    },

    deleteData: async <T>(path: string, init?: RequestInit): Promise<T> => {
        const body = await request<unknown>(path, { ...init, method: 'DELETE' }, TELEPHONY_BASE);
        return unwrapEnvelope<T>(body);
    },
};

/**
 * Relationships-service browser client. Used by the dashboard's People tab
 * to hit the relationships service (today's `apps/relationships`) directly for
 * per-viewer CRM state — notes/tags about a person. Paths are root-mounted
 * on the service, NOT under `/api/v1` — e.g. `/people/:targetUid/notes`
 * resolves to `https://relationships.example/people/:targetUid/notes`.
 *
 * Auth: browser sends the Firebase ID token via the `useAuthenticatedApi()`
 * `relationships` wrapper at call sites (same token plumbing as `telephony`).
 *
 * If `NEXT_PUBLIC_RELATIONSHIPS_BASE_URL` is unset (dev fallback), requests
 * resolve to same-origin which will 404 — set the env var, or run the
 * service locally and point at it.
 */
export const relationshipsApi = {
    get: <T = unknown>(path: string, init?: RequestInit) =>
        request<T>(path, { ...init, method: 'GET' }, RELATIONSHIPS_BASE),

    post: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
        request<T>(
            path,
            { ...init, method: 'POST', body: body != null ? JSON.stringify(body) : undefined },
            RELATIONSHIPS_BASE,
        ),

    delete: <T = unknown>(path: string, init?: RequestInit) =>
        request<T>(path, { ...init, method: 'DELETE' }, RELATIONSHIPS_BASE),

    // ---- Envelope-aware variants ---- (see `api.getData` etc. above)

    getData: async <T>(path: string, init?: RequestInit): Promise<T> => {
        const body = await request<unknown>(path, { ...init, method: 'GET' }, RELATIONSHIPS_BASE);
        return unwrapEnvelope<T>(body);
    },

    postData: async <T>(path: string, body?: unknown, init?: RequestInit): Promise<T> => {
        const raw = await request<unknown>(
            path,
            { ...init, method: 'POST', body: body != null ? JSON.stringify(body) : undefined },
            RELATIONSHIPS_BASE,
        );
        return unwrapEnvelope<T>(raw);
    },

    deleteData: async <T>(path: string, init?: RequestInit): Promise<T> => {
        const body = await request<unknown>(path, { ...init, method: 'DELETE' }, RELATIONSHIPS_BASE);
        return unwrapEnvelope<T>(body);
    },
};
