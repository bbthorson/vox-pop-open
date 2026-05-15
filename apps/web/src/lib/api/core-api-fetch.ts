import 'server-only';
import { cookies, headers } from 'next/headers';
import { z } from 'zod';
import { APP_CONFIG } from '@/config/app';
import { SESSION_COOKIE_NAME } from '@/lib/constants';

/**
 * Per-request timeout for core-api fetches. 15s is generous for normal
 * round-trips (Firebase App Hosting same-region p99 ~50–500ms) but fails
 * fast if the upstream wedges — preventing one stuck request from holding
 * a Next.js handler slot for its full 30s ceiling and chaining the
 * resource exhaustion.
 *
 * (`getJson` in server-proxy-http.ts does not yet enforce a timeout. Adding
 * one there is a separate hardening pass — out of scope for this file but
 * worth doing.)
 */
const FETCH_TIMEOUT_MS = 15_000;

/**
 * Thrown by `coreApiFetch` when the upstream response is non-2xx. Carries
 * the HTTP status and request path so callers can branch structurally
 * (`err instanceof CoreApiFetchError && err.status === 404`) instead of
 * regex-matching the message — message format is for humans / logs, not
 * for control flow.
 */
export class CoreApiFetchError extends Error {
    constructor(
        public readonly status: number,
        public readonly path: string,
        message: string,
    ) {
        super(message);
        this.name = 'CoreApiFetchError';
    }
}

/**
 * HTTP fetch helper for **hybrid orchestrators** living in
 * `server-proxy-inprocess.ts` — i.e. tier-3 service-layer methods that
 * compose a view by reading from core-api over HTTP (and, eventually, from
 * Firestore-or-HTTP enrichment sources) and merging the result before
 * returning to the UI. See
 * [specs/data-separation.md](../../../../../specs/data-separation.md) §3
 * (enrichments) and §12 (migration playbook).
 *
 * Why a separate helper from `server-proxy-http.ts`'s `getJson`:
 *   1. `getJson` assumes a `{ success: true, data: ... }` envelope and
 *      surfaces only the inner `data`. Orchestrators frequently want richer
 *      response shapes — paginated arrays with a sibling cursor, composites
 *      across resources, multi-leg responses — where envelope-stripping
 *      gets in the way.
 *   2. Hybrid orchestrators should not import from `server-proxy-http.ts`:
 *      that file is the legacy pure-HTTP transport, and the spec calls for
 *      hybrid orchestration to live exclusively in `server-proxy-inprocess.ts`.
 *      A shared helper lives in this neutral file.
 *
 * Auth + base-URL plumbing mirrors `getJson`: forwards the incoming
 * Authorization header if present, otherwise pulls the session cookie and
 * re-wraps it as `Bearer <cookie>`. Base URL comes from `CORE_API_BASE_URL`
 * (Phase 4a transport flip) with `APP_CONFIG.BASE_URL` as same-origin
 * fallback.
 */
export async function coreApiFetch<S extends z.ZodTypeAny>(
    path: string,
    schema: S,
): Promise<z.infer<S>> {
    const base = process.env.CORE_API_BASE_URL || APP_CONFIG.BASE_URL;

    // Auth: prefer the upstream Authorization header (set by middleware in
    // the SSR pipeline); fall back to the session cookie re-wrapped as a
    // Bearer token. Both reads are try/catch'd because `headers()` and
    // `cookies()` can throw outside a request scope (static generation,
    // background work). NEVER read the host from request headers — that's
    // an SSRF / Host Header Injection vector.
    let authHeader: string | null = null;
    try {
        authHeader = (await headers()).get('authorization');
    } catch {
        // headers() unavailable — fall through to cookie lookup.
    }
    if (!authHeader) {
        try {
            const cookieStore = await cookies();
            const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
            if (sessionCookie) {
                authHeader = `Bearer ${sessionCookie}`;
            }
        } catch {
            // cookies() can throw in some edge contexts — silent fallthrough.
        }
    }

    // Bound the request with an AbortController so a wedged upstream can't
    // hold this Next.js handler slot open. The timer is cleared on either
    // success or failure so it never lingers as an unref'd open handle.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    // Normalize the join — `base` may have a trailing slash from env config
    // (`CORE_API_BASE_URL=https://api.example.com/`) and `path` always starts
    // with `/api/v1/...`, so naive concatenation yields `//api/v1/...`. Most
    // backends tolerate it; some proxies/CDNs don't. PR #383 caught the same
    // pattern in `resolveBase` for the browser-side client. (`getJson` in
    // server-proxy-http.ts has the same `${base}${path}` shape and would
    // benefit from this same normalization — out of scope for this file.)
    const url = `${base.replace(/\/$/, '')}/${path.replace(/^\//, '')}`;

    let res: Response;
    try {
        res = await fetch(url, {
            headers: authHeader ? { authorization: authHeader } : {},
            signal: controller.signal,
            // `no-store` avoids Next's Data Cache layering another cache on top
            // of the per-render React `cache()` wrappers individual methods use.
            cache: 'no-store',
        });
    } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
            throw new Error(`coreApiFetch timeout after ${FETCH_TIMEOUT_MS}ms on ${path}`);
        }
        throw err;
    } finally {
        clearTimeout(timer);
    }

    if (!res.ok) {
        // Surface the response body in the error — core-api errors carry
        // `{ status, message, requestId }` which is the difference between
        // "500" and "500 because the prompt didn't exist". Truncate to 1KB
        // so a misbehaving proxy returning a multi-MB HTML error page can't
        // flood logs or balloon memory. `.catch` guards against networks
        // that hang up before the body lands.
        const errorBody = await res.text().then((t) => t.slice(0, 1000)).catch(() => '');
        throw new CoreApiFetchError(
            res.status,
            path,
            `coreApiFetch ${res.status} on ${path}${errorBody ? `: ${errorBody}` : ''}`,
        );
    }

    const raw = await res.json();
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
        throw new Error(`coreApiFetch invalid response on ${path}: ${parsed.error.message}`);
    }
    return parsed.data;
}

/**
 * Encode a flat record of query params into a URL suffix appended to `path`,
 * skipping `undefined`, `null`, and empty-string values. Picks `?` or `&` as
 * the separator based on whether `path` already contains a query string —
 * so callers can pass either a bare path or a path that already carries
 * params without producing `?x=1?y=2`.
 *
 * Used by orchestrators that build core-api URLs from filter/pagination
 * inputs. Mirrors the `withQuery` helper in `server-proxy-http.ts` but is
 * co-located here so orchestrators don't reach across the HTTP/inprocess
 * boundary.
 */
export function withQuery(path: string, params: Record<string, string | number | boolean | null | undefined>): string {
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
