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
 * One sibling service (`telephonyApi`) remains, because it is genuinely a
 * different origin with root-mounted paths. `relationshipsApi` used to sit
 * beside it; its routes moved onto the BFF under `/api/v1/people/*`, so CRM
 * notes/tags now go through `api` like everything else.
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
 * Normalize a root-mounted sibling service's base URL for browser fetches.
 *
 * Shared by telephony and relationships: both are separate origins whose
 * routes are root-mounted (NOT under `/api/v1`), and both fall back to
 * same-origin when their env var is unset so local dev works without the
 * service running.
 *
 * That fallback is a landmine in production. Same-origin means the request
 * lands on apps/web, which has no such route, so it 404s — and every caller
 * treats a 404 as "no data" rather than "misconfigured": notes/tags render
 * empty, optimistic tag writes roll back, and the only trace is a
 * `console.error` in the user's browser. The telephony version of exactly
 * this cost a debugging cycle already (see the `ALLOWED_ORIGINS` postmortem
 * in commit da723de). So: keep the dev fallback, but say so loudly once at
 * module init when it engages in a production build, naming the variable to
 * set. Behavior is otherwise unchanged.
 */
function resolveSiblingServiceBase(
    baseUrl: string | undefined,
    envVarName: string,
    serviceName: string,
): string {
    // Strip trailing slash so concatenation with root-mounted paths
    // (`/users/me/...`, `/people/...`) doesn't yield a double slash.
    const normalized = (baseUrl || '').replace(/\/$/, '');

    if (!normalized && process.env.NODE_ENV === 'production') {
        console.error(
            `[bff-client] ${envVarName} is not set. Calls to the ${serviceName} service will ` +
                `resolve same-origin and 404 silently. Set ${envVarName} to the deployed ` +
                `${serviceName} origin.`,
        );
    }

    return normalized;
}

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
    return resolveSiblingServiceBase(
        telephonyBaseUrl,
        'NEXT_PUBLIC_TELEPHONY_BASE_URL',
        'telephony',
    );
}

const TELEPHONY_BASE = resolveTelephonyBase();

/*
 * There is deliberately NO `resolveRelationshipsBase` here anymore.
 *
 * Per-viewer CRM state (notes/tags, identity-merge) used to live behind its own
 * origin at `apps/relationships`, reached via `NEXT_PUBLIC_RELATIONSHIPS_BASE_URL`.
 * That service was never deployed and the variable was set nowhere, so every
 * call fell through to the same-origin dev fallback and 404'd silently. The
 * routes now live on the BFF under `/api/v1/people/*` alongside the audience
 * list they belong with, so they go through the plain `api` client below — one
 * origin, no extra env var, no fallback to get wrong.
 */

/**
 * Paths that must always resolve to the app's OWN origin even though the rest of
 * the client fetches cross-origin to the BFF.
 *
 *   - `/auth/session`: the `__session` cookie that RSC's `verifySessionCookie()`
 *     reads is per-origin by browser design. Set from a cross-origin response it
 *     would be scoped to the BFF's origin, where this app's RSC could never read
 *     it. So the cookie mint stays same-origin, and the Next.js route behind it
 *     calls the BFF server-to-server (`ensureSessionCookie`, F7 G1).
 *   - the `/atproto/*` OAuth cluster (`authorize-login`, `callback`,
 *     `client-metadata.json`): the OAuth client *is* this origin (its id is the
 *     metadata URL, its redirect URIs are here), and the nonce cookie binding a
 *     sign-in to the browser is set on it (`apps/web/src/lib/atproto/auth.ts`).
 *     There is no version of these that can live elsewhere.
 *
 *     `consume-token` used to be listed too. The browser login now finishes with
 *     `Set-Cookie` in the callback itself, so the route was removed, and its
 *     entry here outlived it. Two apps/web routes in the cluster are
 *     deliberately absent because nothing calls them through this client: the
 *     mobile app posts to `exchange-code` and apps/public posts to
 *     `authorize-responder`, each by absolute URL.
 *
 *     `authorize` used to be a fifth member — the entry point of the *connect*
 *     ceremony, where an already-signed-in user attached a Bluesky identity.
 *     Bluesky became the login (PR #642), which left it with no caller in any
 *     app; it and the callback branch it fed were removed rather than kept as a
 *     live identity-write endpoint nothing pointed at.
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
    '/atproto/authorize-login',
    '/atproto/callback',
    '/atproto/client-metadata.json',
    '/atproto/posting',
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
    /**
     * The envelope's machine-readable `error.code`, when the server sent one.
     *
     * Carried because `message` is server-authored prose: branching on it means
     * matching strings, and a copy edit then silently changes control flow. The
     * concrete case that forced this is `TIER_REQUIRED` — a client has to be
     * able to recognise a paid-feature refusal and show an upsell rather than
     * echo a sentence written for a log.
     */
    code?: string;
    /**
     * `error.feature` from a `TIER_REQUIRED` refusal — which gate tripped.
     *
     * Typed as `string` rather than `FeatureId` on purpose: this is transport,
     * parsing an untrusted wire value, and narrowing to the enum is the
     * consumer's job (`FeatureIdSchema.safeParse`). Claiming the narrower type
     * here would be an unchecked cast wearing a type annotation.
     */
    feature?: string;
    /**
     * The envelope's `requestId`: the id the BFF logged this request under.
     *
     * Carried so a generic failure can show it. "Something went wrong" on its
     * own leaves nothing to search the logs for, and a person who saw it on a
     * phone cannot open devtools to find the response. A short reference next
     * to the message is enough to find the log line from a screenshot.
     */
    requestId?: string;

    constructor(
        status: number,
        message: string,
        opts: { code?: string; feature?: string; requestId?: string } = {},
    ) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        this.code = opts.code;
        this.feature = opts.feature;
        this.requestId = opts.requestId;
    }
}

/**
 * Turn a non-2xx response into an `ApiError`, reading the standard error
 * envelope when the body is one.
 *
 * Phase 4 error envelope: `{ success: false, error: { message, code? }, requestId }`.
 * `body.error.message` is the canonical field; the legacy top-level `message`
 * and the intermediate `error: <string>` shapes are gone post-flip, so no
 * fallback chain is needed. Defensive `typeof message === 'string'` check
 * matches `unwrapEnvelope` so a malformed body (e.g.
 * `{ error: { message: { ... } } }`) can't smuggle a non-string value into the
 * ApiError constructor and surface as `[object Object]`.
 */
async function apiErrorFrom(res: Response): Promise<ApiError> {
    const body = await res.json().catch(() => null);
    const message =
        (body &&
        typeof body === 'object' &&
        body.error &&
        typeof body.error === 'object' &&
        typeof body.error.message === 'string'
            ? body.error.message
            : undefined) ?? `Request failed (${res.status})`;
    // Same defensive `typeof` posture as `message` above: these come off an
    // untrusted body, so a non-string is dropped rather than propagated.
    const err = body?.error;
    // The envelope's `requestId`, or the `X-Request-ID` header the BFF sets on
    // every response (and exposes to browsers through CORS) when the body is
    // not an envelope at all.
    const requestId =
        typeof body?.requestId === 'string' && body.requestId !== 'unknown'
            ? body.requestId
            : (res.headers.get('x-request-id') ?? undefined);
    return new ApiError(res.status, message, {
        code: typeof err?.code === 'string' ? err.code : undefined,
        feature: typeof err?.feature === 'string' ? err.feature : undefined,
        requestId,
    });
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

    if (!res.ok) throw await apiErrorFrom(res);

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

    put: <T = unknown>(path: string, body?: unknown, init?: RequestInit) =>
        request<T>(path, { ...init, method: 'PUT', body: body != null ? JSON.stringify(body) : undefined }),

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

    getData: async <T>(path: string, init?: RequestInit & { schema?: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: unknown } } }): Promise<T> => {
        const { schema, ...reqInit } = init ?? {};
        const body = await request<unknown>(path, { ...reqInit, method: 'GET' });
        const data = unwrapEnvelope<T>(body);
        if (!schema) return data;
        const parsed = schema.safeParse(data);
        if (!parsed.success) throw new ApiError(502, 'Unexpected response shape');
        return parsed.data;
    },

    postData: async <T>(path: string, body?: unknown, init?: RequestInit & { schema?: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: unknown } } }): Promise<T> => {
        const { schema, ...reqInit } = init ?? {};
        const raw = await request<unknown>(path, {
            ...reqInit,
            method: 'POST',
            body: body != null ? JSON.stringify(body) : undefined,
        });
        const data = unwrapEnvelope<T>(raw);
        if (!schema) return data;
        const parsed = schema.safeParse(data);
        if (!parsed.success) throw new ApiError(502, 'Unexpected response shape');
        return parsed.data;
    },

    patchData: async <T>(path: string, body?: unknown, init?: RequestInit & { schema?: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: unknown } } }): Promise<T> => {
        const { schema, ...reqInit } = init ?? {};
        const raw = await request<unknown>(path, {
            ...reqInit,
            method: 'PATCH',
            body: body != null ? JSON.stringify(body) : undefined,
        });
        const data = unwrapEnvelope<T>(raw);
        if (!schema) return data;
        const parsed = schema.safeParse(data);
        if (!parsed.success) throw new ApiError(502, 'Unexpected response shape');
        return parsed.data;
    },

    putData: async <T>(path: string, body?: unknown, init?: RequestInit & { schema?: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: unknown } } }): Promise<T> => {
        const { schema, ...reqInit } = init ?? {};
        const raw = await request<unknown>(path, {
            ...reqInit,
            method: 'PUT',
            // `!= null`, not truthiness: `{ promptId: null }` is a meaningful
            // body (it CLEARS the voicemail pin) and must not be dropped.
            body: body != null ? JSON.stringify(body) : undefined,
        });
        const data = unwrapEnvelope<T>(raw);
        if (!schema) return data;
        const parsed = schema.safeParse(data);
        if (!parsed.success) throw new ApiError(502, 'Unexpected response shape');
        return parsed.data;
    },

    deleteData: async <T>(path: string, init?: RequestInit & { schema?: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: unknown } } }): Promise<T> => {
        const { schema, ...reqInit } = init ?? {};
        const body = await request<unknown>(path, { ...reqInit, method: 'DELETE' });
        const data = unwrapEnvelope<T>(body);
        if (!schema) return data;
        const parsed = schema.safeParse(data);
        if (!parsed.success) throw new ApiError(502, 'Unexpected response shape');
        return parsed.data;
    },

    /**
     * GET a binary body (audio, an image) as a `Blob` — for the few routes whose
     * success response is bytes rather than the JSON envelope.
     *
     * Failures are still envelopes, so a non-2xx throws the same `ApiError`
     * (status, `error.code`) the JSON verbs do — which is also what lets
     * `authenticatedApi.getBlob` retry a 401 with a fresh token. The `Blob`
     * carries the response's `Content-Type` as its `type`.
     */
    getBlob: async (path: string, init?: RequestInit): Promise<Blob> => {
        const res = await fetch(`${effectiveBase(path)}${path}`, { ...init, method: 'GET' });
        if (!res.ok) throw await apiErrorFrom(res);
        return res.blob();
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
 * Auth: browser sends the BFF-issued session token via the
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

