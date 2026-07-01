import { logger } from './logger.js';

/**
 * HTTP client for reaching apps/core-api from the telephony service.
 *
 * Two auth modes:
 *
 *   - **`user`** — forward an end-user's bearer token (received on an
 *     inbound user-auth route in telephony). Used for routes that mutate
 *     a specific user's call-forwarding config, where the canonical
 *     write must run with that user's privileges in core-api.
 *
 *   - **`system`** — use the shared-secret `SYSTEM_AUTH_TOKEN`. Used by
 *     ingress paths where there is no end-user identity (Twilio SIP
 *     webhook arrives, telephony resolves the inbound number → uid via
 *     core-api `/api/v1/call-forwarding/by-*`, then writes the captured
 *     reply via core-api `/api/v1/system/replies` — both system-auth).
 *
 * Config:
 *   - `CORE_API_BASE_URL` — required, no default.
 *   - `SYSTEM_AUTH_TOKEN` — required for system-auth requests. Missing
 *     env var throws a config-shaped error before any HTTP call (so the
 *     mistake surfaces as a 500 in the inbound route, not a confusing
 *     401 from core-api).
 *
 * Envelope handling: core-api responses use either
 *   `{ success: true, data: ... }`  (the call-forwarding-lookup shape)
 * or
 *   `{ success: true, <resourceName>: ... }`  (the replies shape)
 *
 * This helper exposes the parsed JSON verbatim — envelope unwrapping is
 * the caller's responsibility, because the envelope key differs by
 * route. Compare with `apps/web/src/lib/api/server-proxy-http.ts::getJson`
 * which collapses the `.data` envelope and is therefore tied to one shape.
 *
 * Errors: non-2xx → throws `CoreApiClientError` with status + body
 * preview (truncated to 1KB). Network/abort errors throw the underlying
 * error.
 */

const FETCH_TIMEOUT_MS = 15_000;

// Warn-once guard for the VOXPOP_API_BASE_URL fallback. That fallback is the
// expected steady state until ops provisions the BFF backend, and the SIP
// ingress path resolves a reverse-index lookup on every inbound call — so an
// unguarded per-request warn would flood the logs. One line at startup is enough
// to flag the misconfiguration.
let warnedVoxpopUnset = false;

export class CoreApiClientError extends Error {
    constructor(
        public readonly status: number,
        public readonly path: string,
        public readonly bodyPreview: string,
    ) {
        super(
            `core-api ${status} on ${path}${bodyPreview ? `: ${bodyPreview}` : ''}`,
        );
        this.name = 'CoreApiClientError';
    }
}

export type AuthMode =
    | { mode: 'user'; bearer: string }
    | { mode: 'system' }
    | { mode: 'none' };

/**
 * Which backend a request targets:
 *   - `core`   — the Antiphony platform (`CORE_API_BASE_URL`): canonical
 *     users/prompts/replies reads + `POST /api/v1/system/replies`. Used by
 *     `ivr-service.ts`.
 *   - `voxpop` — the Vox Pop BFF (`VOXPOP_API_BASE_URL`): the app-layer
 *     connector-config control plane + the call-forwarding reverse-index, which
 *     migrated off core-api in Stream 4 Phase A3. Used by `forwarding.ts`.
 * Defaults to `core` so existing call sites are unchanged.
 */
export type ServiceTarget = 'core' | 'voxpop';

export interface CoreApiRequestOptions {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    auth: AuthMode;
    body?: unknown;
    requestId?: string;
    service?: ServiceTarget;
}

function resolveBaseUrl(service: ServiceTarget = 'core'): string {
    if (service === 'voxpop') {
        // The BFF base. During the A5 rollout this may be unset before the BFF
        // backend is provisioned; fall back to CORE_API_BASE_URL so telephony
        // still boots (the connector/call-forwarding routes it needs are gone
        // from core-api, so those calls 404 either way until the env is wired —
        // this fallback just avoids a hard config-throw at startup).
        const voxpop = process.env.VOXPOP_API_BASE_URL;
        if (voxpop && voxpop.trim().length > 0) {
            return voxpop.replace(/\/$/, '');
        }
        if (!warnedVoxpopUnset) {
            warnedVoxpopUnset = true;
            logger.warn(
                'VOXPOP_API_BASE_URL is not set — falling back to CORE_API_BASE_URL for BFF-targeted requests; connector/call-forwarding calls will fail until the BFF base URL is configured',
            );
        }
    }
    const base = process.env.CORE_API_BASE_URL;
    if (!base || base.trim().length === 0) {
        throw new Error(
            'CORE_API_BASE_URL is not set — telephony cannot reach core-api',
        );
    }
    return base.replace(/\/$/, '');
}

function resolveSystemToken(): string {
    const token = process.env.SYSTEM_AUTH_TOKEN;
    if (!token || token.trim().length === 0) {
        throw new Error(
            'SYSTEM_AUTH_TOKEN is not set — telephony cannot make system-auth calls to core-api',
        );
    }
    return token;
}

function buildAuthHeader(auth: AuthMode): string | null {
    switch (auth.mode) {
        case 'user':
            // Caller passes the raw token string (without the "Bearer " prefix).
            // Defensively accept either form so user-bearer wiring doesn't
            // accidentally double-wrap.
            return auth.bearer.startsWith('Bearer ')
                ? auth.bearer
                : `Bearer ${auth.bearer}`;
        case 'system':
            return `Bearer ${resolveSystemToken()}`;
        case 'none':
            return null;
    }
}

export async function coreApiRequest<T = unknown>(
    path: string,
    options: CoreApiRequestOptions,
): Promise<T> {
    const base = resolveBaseUrl(options.service);
    const url = `${base}/${path.replace(/^\//, '')}`;

    const headers: Record<string, string> = {
        accept: 'application/json',
    };
    const authHeader = buildAuthHeader(options.auth);
    if (authHeader) headers.authorization = authHeader;
    if (options.body !== undefined) {
        headers['content-type'] = 'application/json';
    }
    if (options.requestId) {
        headers['x-request-id'] = options.requestId;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    let res: Response;
    try {
        res = await fetch(url, {
            method: options.method ?? 'GET',
            headers,
            body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
            signal: controller.signal,
        });
    } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
            throw new Error(
                `core-api request timed out after ${FETCH_TIMEOUT_MS}ms on ${path}`,
            );
        }
        throw err;
    } finally {
        clearTimeout(timer);
    }

    if (!res.ok) {
        const bodyPreview = await res
            .text()
            .then((t) => t.slice(0, 1000))
            .catch(() => '');
        logger.warn(
            {
                requestId: options.requestId,
                method: options.method ?? 'GET',
                path,
                status: res.status,
            },
            '[core-api-client] non-2xx response',
        );
        throw new CoreApiClientError(res.status, path, bodyPreview);
    }

    // 204 No Content — return null cast to T.
    if (res.status === 204) {
        return null as T;
    }

    return (await res.json()) as T;
}

export function withQuery(
    path: string,
    params: Record<string, string | number | boolean | null | undefined>,
): string {
    const usp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v === null || v === undefined || v === '') continue;
        usp.set(k, String(v));
    }
    const qs = usp.toString();
    if (!qs) return path;
    const separator = path.includes('?') ? '&' : '?';
    return `${path}${separator}${qs}`;
}
