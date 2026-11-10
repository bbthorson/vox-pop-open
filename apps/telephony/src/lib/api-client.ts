import { logger } from './logger.js';

/**
 * HTTP client for reaching the **Vox Pop BFF** (`@vox-pop/api`) from the
 * telephony service.
 *
 * As of Stream 4 F7 C this is telephony's *only* upstream. It used to speak to
 * two — the BFF for the connector control-plane, and the retiring `core-api`
 * (`CORE_API_BASE_URL`) for canonical users/prompts/replies — selected per call
 * by a `ServiceTarget`. That target is gone: every read and write telephony
 * makes now has a BFF route behind it (`system/voicemail/routing`,
 * `system/users/*`, `system/audio/upload`, `system/replies`), so there is
 * nothing left to disambiguate.
 *
 * Two auth modes:
 *
 *   - **`user`** — forward an end-user's bearer token (received on an inbound
 *     user-auth route in telephony). Used for routes that mutate a specific
 *     user's call-forwarding config, where the write must run with that user's
 *     privileges.
 *
 *   - **`system`** — the shared-secret `SYSTEM_AUTH_TOKEN`. Used by ingress
 *     paths where there is no end-user identity: a Twilio SIP webhook arrives,
 *     telephony resolves the inbound number → uid, and writes the captured
 *     voicemail as a reply — all system-auth.
 *
 * Config:
 *   - `VOXPOP_API_BASE_URL` — required, no default.
 *   - `SYSTEM_AUTH_TOKEN_TELEPHONY` (legacy fallback: `SYSTEM_AUTH_TOKEN`) —
 *     required for system-auth requests. A missing env var
 *     throws a config-shaped error before any HTTP call, so the mistake surfaces
 *     as a 500 in the inbound route rather than a confusing upstream 401.
 *
 * Envelope handling: this helper exposes the parsed JSON verbatim — unwrapping
 * `{success, data}` is the caller's job, because the envelope key still differs
 * by route on a couple of legacy paths.
 *
 * Errors: non-2xx → throws `ApiClientError` with status + a 1KB body preview.
 * Network/abort errors throw the underlying error.
 */

const FETCH_TIMEOUT_MS = 15_000;

/**
 * Uploads stream audio and need a far larger budget than a JSON round trip —
 * the same split the BFF makes on its own calls to Antiphony.
 */
const UPLOAD_TIMEOUT_MS = 60_000;

export class ApiClientError extends Error {
    constructor(
        public readonly status: number,
        public readonly path: string,
        public readonly bodyPreview: string,
    ) {
        super(`vox-pop-api ${status} on ${path}${bodyPreview ? `: ${bodyPreview}` : ''}`);
        this.name = 'ApiClientError';
    }
}

type AuthMode =
    | { mode: 'user'; bearer: string }
    | { mode: 'system' }
    | { mode: 'none' };

interface ApiRequestOptions {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    auth: AuthMode;
    body?: unknown;
    /**
     * Multipart body, for binary uploads. Mutually exclusive with `body`. The
     * `Content-Type` header is deliberately NOT set when this is present —
     * `fetch` must generate it so the multipart boundary survives.
     */
    formData?: FormData;
    requestId?: string;
    /**
     * Sent as `Idempotency-Key`. Load-bearing on the voicemail write: Twilio
     * retries a webhook it thinks failed, and a retried recording must not
     * become a second reply post.
     */
    idempotencyKey?: string;
}

function resolveBaseUrl(): string {
    const base = process.env.VOXPOP_API_BASE_URL;
    if (!base || base.trim().length === 0) {
        throw new Error('VOXPOP_API_BASE_URL is not set — telephony cannot reach the Vox Pop API');
    }
    return base.replace(/\/$/, '');
}

/**
 * Telephony's own system-auth secret.
 *
 * `SYSTEM_AUTH_TOKEN_TELEPHONY` first, falling back to the legacy shared
 * `SYSTEM_AUTH_TOKEN`. The BFF identifies the caller by which secret it sees
 * and checks it against a per-route allowlist, so once this Worker has a secret
 * of its own it can reach only the routes telephony actually needs — and
 * notably not `system/auth/*` (session minting), `system/users/:uid/tier`
 * (paid-tier grants) or the `system/atproto*` cluster. That matters here more
 * than anywhere: this Worker's front door is an unauthenticated Twilio webhook.
 *
 * The fallback is what lets the allowlist deploy before the secrets exist.
 * Provisioning `SYSTEM_AUTH_TOKEN_TELEPHONY` and redeploying this Worker is the
 * whole rotation — no BFF change.
 */
function resolveSystemToken(): string {
    const token = (
        process.env.SYSTEM_AUTH_TOKEN_TELEPHONY ?? process.env.SYSTEM_AUTH_TOKEN
    )?.trim();
    if (!token) {
        throw new Error(
            'SYSTEM_AUTH_TOKEN_TELEPHONY (or the legacy SYSTEM_AUTH_TOKEN) is not set — telephony cannot make system-auth calls',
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
            return auth.bearer.startsWith('Bearer ') ? auth.bearer : `Bearer ${auth.bearer}`;
        case 'system':
            return `Bearer ${resolveSystemToken()}`;
        case 'none':
            return null;
    }
}

export async function apiRequest<T = unknown>(path: string, options: ApiRequestOptions): Promise<T> {
    const base = resolveBaseUrl();
    const url = `${base}/${path.replace(/^\//, '')}`;

    const headers: Record<string, string> = {
        accept: 'application/json',
    };
    const authHeader = buildAuthHeader(options.auth);
    if (authHeader) headers.authorization = authHeader;
    // Only for JSON — a multipart body must let `fetch` set Content-Type itself.
    if (options.body !== undefined) {
        headers['content-type'] = 'application/json';
    }
    if (options.requestId) {
        headers['x-request-id'] = options.requestId;
    }
    if (options.idempotencyKey) {
        headers['idempotency-key'] = options.idempotencyKey;
    }

    // What logs and error messages get: the path with no query string. Lookups
    // carry a caller's phone number there (`?phone=+1555…`), and both this
    // module's warn line and the thrown errors' messages end up in logs.
    const loggedPath = path.split('?')[0];

    const controller = new AbortController();
    const timeoutMs = options.formData ? UPLOAD_TIMEOUT_MS : FETCH_TIMEOUT_MS;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let res: Response;
    try {
        res = await fetch(url, {
            method: options.method ?? 'GET',
            headers,
            body: options.formData ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
            signal: controller.signal,
        });
    } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
            throw new Error(`vox-pop-api request timed out after ${timeoutMs}ms on ${loggedPath}`);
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
                path: loggedPath,
                status: res.status,
            },
            '[api-client] non-2xx response',
        );
        throw new ApiClientError(res.status, loggedPath, bodyPreview);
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
