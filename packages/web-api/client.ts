/**
 * Centralized API client for all /api/v1/ endpoints.
 * Handles JSON serialization, error parsing, and base path.
 *
 * Usage:
 *   import { api, ApiError } from './client';
 *   const data = await api.get<UserProfile>('/users/me');
 *   const result = await api.post('/replies', { promptId, audioUrl });
 *
 * @see specs/client-caller-split.md (Option B phase 1) for the env-var-
 *      gated cross-origin transport.
 */

import { unwrapEnvelope } from './envelope';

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
 * Resolve the Vox Pop BFF's base URL for browser-side fetches.
 *
 * The BFF (`apps/vox-pop-api`) is the app-layer composition service in front
 * of Antiphony (Stream 4). Unlike telephony/relationships, its routes DO live
 * under `/api/v1` (it deliberately mirrors core-api's prefix so a caller flip
 * is a base-URL swap) — so this appends `BASE_PATH`, matching `resolveBase`
 * rather than the root-mounted `resolveTelephonyBase`.
 *
 * When `NEXT_PUBLIC_VOXPOP_API_BASE_URL` is unset, callers fall back to the
 * legacy core-api path (create-prompt is gated on this var — see
 * `apps/web/src/hooks/use-prompt-creation.ts`). The empty-string → same-origin
 * fallback is only reached under misconfiguration; `isVoxPopBffConfigured()`
 * lets callers detect the unset case explicitly.
 *
 * Exported for unit tests.
 */
export function resolveVoxPopBase(
    voxPopApiBaseUrl: string | undefined = process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL,
): string {
    return voxPopApiBaseUrl ? `${voxPopApiBaseUrl}${BASE_PATH}` : BASE_PATH;
}

const VOXPOP_BASE = resolveVoxPopBase();

/**
 * True when the browser bundle is configured to reach the Vox Pop BFF. Callers
 * (e.g. create-prompt) branch on this to decide between the BFF write path and
 * the legacy core-api one — the reversible, ship-dark gate mirroring the
 * server-side `VOXPOP_API_BASE_URL` read gate (Stream 4 F5).
 */
export function isVoxPopBffConfigured(
    voxPopApiBaseUrl: string | undefined = process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL,
): boolean {
    return !!voxPopApiBaseUrl;
}

/**
 * Paths that must always resolve to the apps/web origin even when
 * NEXT_PUBLIC_CORE_API_BASE_URL is set (i.e. the rest of the client is
 * fetching cross-origin to core-api).
 *
 *   - `/auth/session`: the `__session` cookie used by RSC's
 *     `verifySessionCookie()` is per-origin by browser design. Setting it
 *     from a cross-origin response would scope it to core-api's origin,
 *     where apps/web's RSC could never read it. Until/unless core-api
 *     and apps/web share a cookie domain (see specs/auth-architecture.md
 *     § Cross-Origin Topology), `/auth/session` stays same-origin.
 *   - `/atproto/authorize`, `/atproto/authorize-login`, `/atproto/callback`,
 *     `/atproto/client-metadata.json`, `/atproto/consume-token`,
 *     `/atproto/publish-prompt`: the AT Protocol OAuth + publish cluster. These
 *     live ONLY on apps/web — they need the DPoP-bound OAuth session held by
 *     the `@atproto/oauth-client-node` agent on this origin, and the callback
 *     URL is registered per-PDS. core-api has no equivalent routes, so a call
 *     that leaks to the cross-origin base 404s. `/atproto/disconnect` was the
 *     one pure backend op in this cluster and moved to core-api in PR-F3b
 *     stage 2.
 *
 *     (`authorize-login`, `consume-token`, `publish-prompt` were ADDED to this
 *     list when `publish-prompt` was found 404ing in production: it's called via
 *     the cross-origin-capable `authenticatedApi`, and being absent here it
 *     resolved to `api.voxpop…/api/v1/atproto/publish-prompt` → core-api → 404.
 *     The other two are reached via raw same-origin `fetch` today, but are
 *     listed for correctness so a future client-routed call can't regress.)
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
    '/atproto/publish-prompt',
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

/**
 * Vox Pop BFF browser client (Stream 4). Used for browser-direct writes/reads
 * to `apps/vox-pop-api` — starting with create-prompt (`POST /api/v1/prompts`).
 * Unlike `telephonyApi`/`relationshipsApi`, its base already carries `/api/v1`
 * (`resolveVoxPopBase`), so paths are given prefix-relative (`/prompts`), same
 * as the core-api `api` client — a caller can move from `api` to `voxPopApi`
 * by swapping the client, not the path.
 *
 * Auth: browser sends the Firebase ID token via `useAuthenticatedApi()`'s
 * `voxPop` wrapper; the BFF verifies it (requireAuth) against real Firebase.
 *
 * If `NEXT_PUBLIC_VOXPOP_API_BASE_URL` is unset, requests resolve same-origin
 * (misconfiguration) — callers should gate on `isVoxPopBffConfigured()`.
 */
export const voxPopApi = {
    get: <T = unknown>(path: string, init?: RequestInit) =>
        request<T>(path, { ...init, method: 'GET' }, VOXPOP_BASE),

    post: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
        request<T>(
            path,
            { ...init, method: 'POST', body: body != null ? JSON.stringify(body) : undefined },
            VOXPOP_BASE,
        ),

    patch: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
        request<T>(
            path,
            { ...init, method: 'PATCH', body: body != null ? JSON.stringify(body) : undefined },
            VOXPOP_BASE,
        ),

    delete: <T = unknown>(path: string, init?: RequestInit) =>
        request<T>(path, { ...init, method: 'DELETE' }, VOXPOP_BASE),

    // ---- Envelope-aware variants ---- (see `api.getData` etc. above)

    getData: async <T>(path: string, init?: RequestInit): Promise<T> => {
        const body = await request<unknown>(path, { ...init, method: 'GET' }, VOXPOP_BASE);
        return unwrapEnvelope<T>(body);
    },

    postData: async <T>(path: string, body?: unknown, init?: RequestInit): Promise<T> => {
        const raw = await request<unknown>(
            path,
            { ...init, method: 'POST', body: body != null ? JSON.stringify(body) : undefined },
            VOXPOP_BASE,
        );
        return unwrapEnvelope<T>(raw);
    },

    patchData: async <T>(path: string, body?: unknown, init?: RequestInit): Promise<T> => {
        const raw = await request<unknown>(
            path,
            { ...init, method: 'PATCH', body: body != null ? JSON.stringify(body) : undefined },
            VOXPOP_BASE,
        );
        return unwrapEnvelope<T>(raw);
    },

    deleteData: async <T>(path: string, init?: RequestInit): Promise<T> => {
        const body = await request<unknown>(path, { ...init, method: 'DELETE' }, VOXPOP_BASE);
        return unwrapEnvelope<T>(body);
    },

    /**
     * Raw fetch against the BFF, for the one thing the JSON verbs can't carry:
     * a multipart `FormData` upload (`POST /audio/upload`). Mirrors `api.raw`.
     */
    raw: (path: string, init?: RequestInit) => fetch(`${VOXPOP_BASE}${path}`, init),
};
