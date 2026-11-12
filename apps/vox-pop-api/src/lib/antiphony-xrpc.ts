import type { Context } from 'hono';
import { z } from 'zod';
import type { XrpcNsidValue } from 'shared/nsid';
import { logger } from './logger.js';
import { fetchUpstream, type CallOptions } from './antiphony-client.js';

/**
 * The BFF's caller for Antiphony's **XRPC** surface (`/xrpc/{nsid}`).
 *
 * Every Antiphony call before this one went through the REST helpers in
 * `antiphony-client.ts`, which unwrap a `{ success, data }` envelope. New calls
 * go over XRPC (decided 2026-11-11); existing REST calls stay. This is the
 * single place that speaks the XRPC wire shape, so the methods still to come
 * (the remote-post family: `registerPost`, `getRemotePosts`, `listRemotePosts`,
 * `unregisterPost`, …) are each one call to {@link callAntiphonyXrpc} with an
 * NSID from `XRPC_NSID` and an upstream schema.
 *
 * ## What it shares with the REST client, and what it doesn't
 *
 * The request goes through the same `fetchUpstream` funnel as every REST call,
 * so everything that decides *whether and how* a request leaves the process is
 * identical and cannot drift: the base URL, the service-token bearer, the
 * signed service-auth header (whose `lxm` claim carries the NSID for an
 * `/xrpc/` path, `antiphony-service-auth.ts`), the optional acting-actor
 * headers, the timeout, request-id propagation, the fail-closed checks (a
 * phone- or email-shaped acting actor, a missing token) and the local stub.
 *
 * Only the reading of the answer differs:
 *
 * - **Success is the bare JSON body**, no envelope. It is validated against the
 *   caller's schema and never returned unvalidated.
 * - **An error is a non-2xx with `{ error, message }`**, where `error` is a name
 *   callers branch on (`RemotePostNotFound`, `InvalidCursor`, …). The REST
 *   client's `POST_DELETED` 410→404 rewrite does not apply here: XRPC errors
 *   are surfaced as Antiphony named them.
 */

/** One query-string value. Arrays become a repeated parameter (`?uri=a&uri=b`). */
export type XrpcParamValue = string | number | boolean;

/** Query parameters. `undefined` entries are left out, so optional params can be passed through as-is. */
export type XrpcParams = Record<string, XrpcParamValue | readonly XrpcParamValue[] | undefined>;

/**
 * Which kind of method this is, which decides the HTTP shape: a query is `GET`
 * with query parameters, a procedure is `POST` with a JSON body. Upstream's
 * `XRPC_NSID` does not say which a method is, so the caller does.
 */
export type XrpcCall =
    | { type: 'query'; nsid: XrpcNsidValue; params?: XrpcParams }
    | { type: 'procedure'; nsid: XrpcNsidValue; input?: unknown; params?: XrpcParams };

/**
 * The headers an XRPC call may assert beyond the service credential. The
 * tenant-level methods (`getStats`, the remote-post family) need none of them;
 * they are here for the hosted-post methods that act for a user.
 */
export type XrpcOptions = Pick<CallOptions, 'actingActor' | 'actingActorDid' | 'idempotencyKey' | 'timeoutMs'>;

/**
 * The `error` name used when Antiphony answered non-2xx without a well-formed
 * `{ error }` body (a gateway's JSON error, an empty 500). Never a name
 * Antiphony itself sends, so a caller branching on real names cannot match it
 * by accident.
 */
export const XRPC_UNKNOWN_ERROR = 'UnknownError';

/**
 * The outcome of one XRPC call. Every failure is a value, never a throw.
 *
 * - `ok: true` — a 2xx whose body passed the schema; `data` is the parsed value.
 * - `kind: 'xrpc'` — Antiphony answered with an XRPC error. `error` is the name
 *   to branch on, `status` the HTTP status it came with.
 * - `kind: 'transport'` — nothing usable came back: the call was refused before
 *   leaving the process (no token: 503; a PII-shaped acting actor: 500), the
 *   network failed or the body could not be read (502), or the body was not
 *   JSON at all (502). `timedOut` separates running out of budget from the rest.
 * - `kind: 'invalid'` — a 2xx whose body failed the schema (or was not JSON
 *   despite claiming to be). Contract drift, not an outage; `issues` says where.
 */
export type XrpcResult<T> =
    | { ok: true; status: number; data: T }
    | { ok: false; kind: 'xrpc'; status: number; error: string; message: string }
    | { ok: false; kind: 'transport'; status: number; message: string; timedOut: boolean }
    | { ok: false; kind: 'invalid'; status: number; message: string; issues: z.core.$ZodIssue[] };

/** The XRPC error body. `message` is optional in the atproto convention, so it is here too. */
const XrpcErrorBodySchema = z.object({
    error: z.string().min(1),
    message: z.string().optional(),
});

/** `/xrpc/{nsid}` plus the query string, built so a repeated parameter is repeated. */
export function xrpcPath(nsid: XrpcNsidValue, params: XrpcParams = {}): string {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value === undefined) continue;
        // `Array.isArray` does not narrow a `readonly` array out of the union.
        const values: readonly XrpcParamValue[] = Array.isArray(value) ? value : [value as XrpcParamValue];
        for (const v of values) query.append(key, String(v));
    }
    const qs = query.toString();
    return `/xrpc/${nsid}${qs ? `?${qs}` : ''}`;
}

/** Parse a body that already passed `fetchUpstream`'s content-type guard. Empty is `undefined`. */
function parseJson(bodyText: string): { ok: true; value: unknown } | { ok: false } {
    if (!bodyText) return { ok: true, value: undefined };
    try {
        return { ok: true, value: JSON.parse(bodyText) };
    } catch {
        return { ok: false };
    }
}

/**
 * Call one Antiphony XRPC method and validate the answer against `schema`.
 *
 * ```ts
 * const res = await callAntiphonyXrpc(c, { type: 'query', nsid: XRPC_NSID.GetStats }, TenantStatsSchema);
 * if (res.ok) res.data.posts.totals.prompts;
 * else if (res.kind === 'xrpc' && res.error === 'RemotePostNotFound') …
 * ```
 *
 * `c` is nullable for callers outside an inbound request, as with
 * `callAntiphonyJson`; with one, its request id is forwarded as `X-Request-ID`.
 * A procedure with no output can pass `z.undefined()` (an empty body parses as
 * `undefined`).
 */
export async function callAntiphonyXrpc<T>(
    c: Context | null,
    call: XrpcCall,
    schema: z.ZodType<T>,
    opts: XrpcOptions = {},
): Promise<XrpcResult<T>> {
    const requestId = c?.get('requestId');
    const path = xrpcPath(call.nsid, call.params);
    const method = call.type === 'query' ? 'GET' : 'POST';

    // A procedure always sends a body, `{}` when the caller gave none: XRPC
    // procedures take `application/json` input, and a POST without one is a
    // shape some servers refuse before reaching the handler.
    const outcome = await fetchUpstream(c, method, path, {
        ...opts,
        ...(call.type === 'procedure' ? { body: call.input ?? {} } : {}),
    });

    if (!outcome.ok) {
        // Already logged by `fetchUpstream`, with the URL.
        return {
            ok: false,
            kind: 'transport',
            status: outcome.status,
            message: outcome.message,
            timedOut: outcome.timedOut ?? false,
        };
    }

    const parsed = parseJson(outcome.bodyText);
    const success = outcome.status >= 200 && outcome.status < 300;

    if (!success) {
        const body = parsed.ok ? XrpcErrorBodySchema.safeParse(parsed.value) : null;
        const error = body?.success ? body.data.error : XRPC_UNKNOWN_ERROR;
        const message = body?.success ? (body.data.message ?? body.data.error) : 'Upstream request failed';
        logger.warn(
            { requestId, nsid: call.nsid, status: outcome.status, error },
            '[antiphony-xrpc] upstream answered with an XRPC error',
        );
        return { ok: false, kind: 'xrpc', status: outcome.status, error, message };
    }

    if (!parsed.ok) {
        logger.error({ requestId, nsid: call.nsid, status: outcome.status }, '[antiphony-xrpc] 2xx body is not valid JSON');
        return { ok: false, kind: 'invalid', status: 502, message: 'Upstream returned a malformed response', issues: [] };
    }

    const data = schema.safeParse(parsed.value);
    if (!data.success) {
        // Error, not warn: a 2xx that fails our pinned contract is drift between
        // the pin and what is deployed, and nothing retries its way out of it.
        logger.error(
            { requestId, nsid: call.nsid, status: outcome.status, issues: data.error.issues },
            '[antiphony-xrpc] upstream body failed its schema',
        );
        return {
            ok: false,
            kind: 'invalid',
            status: 502,
            message: 'Upstream returned a response that does not match its contract',
            issues: data.error.issues,
        };
    }

    return { ok: true, status: outcome.status, data: data.data };
}
