import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { logger } from './logger.js';
import { errorEnvelope } from './error-envelope.js';

/**
 * Thin HTTP client for the Antiphony platform service (`apps/core-api`,
 * deployed at `api.antiphony.dev`). The BFF calls Antiphony over HTTP rather
 * than importing `@antiphony/core` — the load-bearing dependency boundary
 * (specs/vox-pop-bff.md § "The dependency boundary").
 *
 * Introduced early (A4 pulled forward) for the two organization endpoints that
 * are coupled to the **legacy** prompt/feed model still owned by core-api —
 * `GET /{orgId}/prompts` (org-context prompt list) and
 * `GET /slug/{slug}/profile` (public org-profile aggregation). Those read paths
 * are on the Phase-5 retirement track (legacy prompts/feeds), so rather than
 * drag `PromptService`/`FeedService` into the BFF just to delete them later,
 * the BFF proxies them to core-api, which retains exactly those two org
 * endpoints as the legacy backend.
 */

/** Base URL for the Antiphony platform. Falls back to the local core-api port. */
export function antiphonyBaseUrl(): string {
    // core-api runs on :8090 locally (the firestore emulator owns :8080). In
    // prod, apphosting.yaml sets ANTIPHONY_API_BASE_URL to https://api.antiphony.dev.
    return process.env.ANTIPHONY_API_BASE_URL?.replace(/\/+$/, '') || 'http://localhost:8090';
}

export interface ProxyOptions {
    /** Forward the caller's `Authorization` header (user-auth pass-through). */
    forwardAuth?: boolean;
    /** Append the caller's query string to the upstream URL. */
    forwardQuery?: boolean;
}

/**
 * Proxy a GET to the Antiphony platform and relay its response verbatim.
 *
 * Transparent pass-through: core-api already returns the canonical
 * `{ success, data|error }` envelope with its own status codes (including
 * 403/404), so the BFF relays the upstream body + status rather than
 * re-deriving the contract. Auth is handled by forwarding the caller's bearer;
 * core-api re-runs its own membership/auth checks.
 */
export async function proxyGetToAntiphony(
    c: Context,
    path: string,
    opts: ProxyOptions = {},
): Promise<Response> {
    // Provide a base so a relative `c.req.url` (possible in some test / serverless
    // runtimes) can't throw `TypeError: Invalid URL`. Only `.search` is read, so
    // the base is otherwise irrelevant.
    const qs = opts.forwardQuery ? new URL(c.req.url, 'http://localhost').search : '';
    const url = `${antiphonyBaseUrl()}${path}${qs}`;
    const requestId = c.get('requestId');

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (requestId) headers['X-Request-ID'] = requestId;
    if (opts.forwardAuth) {
        const auth = c.req.header('authorization');
        if (auth) headers['Authorization'] = auth;
    }

    let upstream: Response;
    try {
        upstream = await fetch(url, { method: 'GET', headers });
    } catch (err) {
        logger.error({ err, url, requestId }, '[antiphony-client] upstream fetch failed');
        return c.json(errorEnvelope(c, 'Upstream service unavailable'), 502);
    }

    const contentType = upstream.headers.get('content-type') ?? '';
    const bodyText = await upstream.text();

    // Guard against a proxy/gateway returning HTML (e.g. a 502 error page) —
    // relaying that as-is would break the envelope contract clients rely on.
    if (bodyText && !contentType.includes('application/json')) {
        logger.error(
            { url, status: upstream.status, contentType, requestId },
            '[antiphony-client] non-JSON upstream response',
        );
        return c.json(errorEnvelope(c, 'Upstream returned a malformed response'), 502);
    }

    return c.body(bodyText, upstream.status as ContentfulStatusCode, {
        'Content-Type': 'application/json; charset=utf-8',
    });
}
