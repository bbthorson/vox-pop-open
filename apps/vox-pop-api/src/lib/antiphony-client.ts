import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { BlobRef } from 'shared/types/blob';
import { logger } from './logger.js';
import { signAntiphonyServiceAuth } from './antiphony-service-auth.js';
import { errorEnvelope } from './error-envelope.js';
import { antiphonyStubEnabled, stubUpstream } from './antiphony-stub.js';

/**
 * Thin HTTP client for the Antiphony platform service (standalone
 * `bbthorson/antiphony` repo, deployed at `api.antiphony.dev`). The BFF calls
 * Antiphony over HTTP rather than importing `@antiphony/core` — the
 * load-bearing dependency boundary (specs/archive/vox-pop-bff.md § "The dependency
 * boundary").
 *
 * **Auth (F1):** the BFF authenticates to Antiphony as an *application*, per
 * the service-to-service contract in `bbthorson/antiphony`'s
 * `specs/service-auth.md` (PR #12) — a static per-app service token
 * (`ANTIPHONY_SERVICE_TOKEN`, matching this app's entry in Antiphony's
 * `ANTIPHONY_APP_TOKENS`), with the acting end user asserted via
 * `X-Antiphony-Acting-Actor` rather than forwarding the caller's own Firebase
 * bearer. Antiphony derives `originAppId` (tenancy) from the matched token,
 * never from the request. `X-Antiphony-Acting-Actor-Did` (stamped as
 * `authorDid` on created posts) IS now sent, on the two post-creating calls —
 * see `lib/acting-identity.ts` for why only those, and why the acting actor
 * itself stays a Firebase uid rather than becoming the DID.
 *
 * Introduced early (A4 pulled forward) to proxy the two organization reads
 * — `GET /{orgId}/prompts` and `GET /slug/{slug}/profile` — that were then
 * still coupled to the legacy prompt/feed model in `apps/core-api`. That
 * arrangement is gone: core-api was deleted (Stream 4 E2), Antiphony has no
 * organizations surface (orgs are a Vox Pop app construct), and both routes
 * are now served natively — see `adapters/inbound/rest/organizations.ts`.
 * The client itself is load-bearing everywhere else: it is how the BFF reaches
 * the platform for canonical posts, replies, and audio blobs.
 */

/** Upstream call timeout — matches the convention in apps/web's atproto HTTP clients. */
const ANTIPHONY_TIMEOUT_MS = 5_000;

/**
 * Blob uploads get their own, much longer budget: the JSON timeout is sized for
 * a metadata round-trip, but this streams up to 25MB of audio bytes upstream.
 */
const ANTIPHONY_UPLOAD_TIMEOUT_MS = 60_000;

/** Base URL for the Antiphony platform. Falls back to a local platform dev server. */
export function antiphonyBaseUrl(): string {
    // :8090 is the port the platform ran on locally back when it lived in this
    // repo as core-api (the firestore emulator owns :8080); it stays the local
    // default. `dev:stack` doesn't run a platform at all — it sets
    // VOXPOP_ANTIPHONY_STUB=true instead, so this URL is never dialled there.
    // In prod, ANTIPHONY_API_BASE_URL is set on the Cloud Run service to
    // https://api.antiphony.dev.
    return process.env.ANTIPHONY_API_BASE_URL?.replace(/\/+$/, '') || 'http://localhost:8090';
}

/**
 * Antiphony's identity, for the `aud` of a signed service-auth token.
 *
 * Derived from the base URL rather than configured separately, so pointing the
 * BFF at a different Antiphony cannot leave it minting tokens audienced to the
 * old one — the failure that a hardcoded audience invites. `ANTIPHONY_SERVICE_DID`
 * overrides it for the case where the verifier's DID genuinely isn't `did:web`
 * of its own host.
 *
 * Per did:web, a port is part of the identifier and is percent-encoded, so
 * localhost:8090 is `did:web:localhost%3A8090`. Nothing dials that today — dev
 * runs against the stub — but it keeps the local token well-formed rather than
 * silently colliding with the deployed DID.
 */
export function antiphonyServiceDid(): string {
    const configured = process.env.ANTIPHONY_SERVICE_DID?.trim();
    if (configured) return configured;

    const { hostname, port } = new URL(antiphonyBaseUrl());
    return `did:web:${port ? `${hostname}%3A${port}` : hostname}`;
}

/**
 * This app's service token for Antiphony's `ANTIPHONY_APP_TOKENS` registry
 * (`specs/service-auth.md` in `bbthorson/antiphony`). Sourced from Secret
 * Manager in production (bound to the Cloud Run service), `.env` locally.
 * Must match the `vox-pop` entry Antiphony is configured with — rotation is
 * add-new-alongside-old on both sides, then drop the old entry.
 */
function antiphonyServiceToken(): string | undefined {
    return process.env.ANTIPHONY_SERVICE_TOKEN;
}

export interface ProxyOptions {
    /**
     * The BFF's own end-user uid to assert as the acting actor, sent as
     * `X-Antiphony-Acting-Actor`. Omit for anonymous/public reads — Antiphony
     * treats a service token with no acting-actor header as a tenancy-scoped,
     * viewer-less request (`canReply: false`).
     */
    actingActor?: string;
    /**
     * The acting actor's AT Protocol DID, sent as `X-Antiphony-Acting-Actor-Did`.
     * Antiphony stamps it as `authorDid` on created posts and trusts the
     * assertion within our tenancy (DID *verification* is an explicit platform
     * non-goal — we performed the OAuth ceremony).
     *
     * Only meaningful on `POST /api/v1/posts`, which is the only thing that
     * stamps it. Build it with `actingIdentity()` (`lib/acting-identity.ts`)
     * rather than resolving a DID by hand at a call site.
     */
    actingActorDid?: string;
    /** Append the caller's query string to the upstream URL. */
    forwardQuery?: boolean;
}

/** `ProxyOptions` plus what a JSON-bodied write needs. */
export interface CallOptions extends ProxyOptions {
    /** JSON request body — serialized and sent with `Content-Type: application/json`. */
    body?: unknown;
    /**
     * Multipart request body, for binary uploads (`uploadBlobToAntiphony`).
     * Mutually exclusive with `body`. The `Content-Type` header is deliberately
     * NOT set when this is present — `fetch` must generate it itself so it can
     * append the multipart boundary.
     */
    formData?: FormData;
    /** Overrides the default per-call timeout (uploads need a bigger budget). */
    timeoutMs?: number;
    /**
     * Forwarded to Antiphony as `Idempotency-Key`. Independent of the BFF's
     * own idempotency store (`lib/idempotency.ts`) — belt-and-suspenders so
     * even a lost/expired BFF-side record can't produce a duplicate post if
     * Antiphony also dedupes on this key.
     */
    idempotencyKey?: string;
}

export interface AntiphonyResult<T> {
    ok: boolean;
    status: number;
    /** Parsed `data` on a `{success:true}` upstream envelope. */
    data?: T;
    /** The upstream error envelope (relayed verbatim), or a synthesized one on a transport/parse failure. */
    errorBody?: { success: false; error: { message: string; code?: string }; requestId: string };
}

type UpstreamOutcome =
    | { ok: true; status: number; bodyText: string }
    | { ok: false; status: number; message: string };

/**
 * True when `value` is shaped like a phone number or an email address — the
 * two personal identifiers this app holds against a uid.
 *
 * The acting actor Vox Pop asserts to Antiphony is an **opaque uid** (`newUid`
 * in `adapters/outbound/postgres/user-auth.ts`). The phone↔uid and DID↔uid
 * mappings live only in this app's `users` table, and that is a decision, not
 * an accident: attribution is app-owned (antiphony
 * `specs/atproto-authority-model.md` § D5), so an exported corpus carries ids
 * only Vox Pop can resolve. A phone number sent as the acting actor would be
 * stamped as a post's `authorId` in another service, which is exactly the leak
 * that decision exists to prevent.
 *
 * Deliberately a denylist of PII shapes rather than an allowlist of uid shapes:
 * uids have taken more than one form over the app's life, and a wrong allowlist
 * fails real requests, where this can only ever catch a bug. A 28-char uid can't
 * trip it — the phone check tops out at 15 digits.
 */
export function looksLikePersonalIdentifier(value: string): boolean {
    if (value.includes('@')) return true;
    const compact = value.replace(/[\s().-]/g, '');
    return /^\+?\d{7,15}$/.test(compact);
}

/**
 * Shared fetch + auth + transport-error handling for both
 * `proxyGetToAntiphony` (relays the raw body) and `callAntiphonyJson`
 * (parses it). Fail-closed on a missing service token (503), a network
 * failure (502), or a non-JSON upstream body (502, e.g. a gateway's HTML
 * error page) — identical posture regardless of which caller is asking.
 */
async function fetchUpstream(
    c: Context | null,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    opts: CallOptions,
): Promise<UpstreamOutcome> {
    // `c` is nullable for callers that run OUTSIDE an inbound request — the
    // enrichment consumer's reconciliation pass has no Hono context to borrow.
    // Only two things here need one (the request-id header and `forwardQuery`),
    // and both degrade cleanly; everything auth-related is process env.
    const requestId = c?.get('requestId');

    // Fail closed before anything leaves the process, stub included, so a test
    // or dev run hits it too. Only a bug can get here: every caller passes a uid.
    if (opts.actingActor && looksLikePersonalIdentifier(opts.actingActor)) {
        logger.error(
            { requestId, method, path },
            '[antiphony-client] acting actor looks like a phone number or email; refusing upstream call',
        );
        return { ok: false, status: 500, message: 'Internal error' };
    }

    // Local-dev short-circuit: serve the whole upstream from an in-memory
    // fixture so `dev:stack` renders data without the real Antiphony service
    // (tech-debt #10, archived to docs/archive/tech-debt-resolved-2026H1.md).
    // Gated entirely by VOXPOP_ANTIPHONY_STUB — inert (and this branch never
    // taken) in every deployed environment. Sits before the token
    // check because the stub authenticates nothing.
    if (antiphonyStubEnabled()) {
        logger.debug({ requestId, method, path }, '[antiphony-client] serving from local stub');
        const stubbed = stubUpstream(c, method, path, opts);
        return { ok: true, status: stubbed.status, bodyText: stubbed.bodyText };
    }

    const serviceToken = antiphonyServiceToken();
    if (!serviceToken || serviceToken.trim().length === 0) {
        // Fail-closed — same posture as SYSTEM_AUTH_TOKEN (system-auth.ts):
        // a misconfigured deployment should refuse the call, not silently
        // drop the auth the upstream expects.
        logger.error(
            { requestId },
            '[antiphony-client] ANTIPHONY_SERVICE_TOKEN is unset; refusing upstream call',
        );
        return { ok: false, status: 503, message: 'Antiphony client not configured' };
    }

    // Provide a base so a relative `c.req.url` (possible in some test / serverless
    // runtimes) can't throw `TypeError: Invalid URL`. Only `.search` is read, so
    // the base is otherwise irrelevant.
    const qs = opts.forwardQuery && c ? new URL(c.req.url, 'http://localhost').search : '';
    const url = `${antiphonyBaseUrl()}${path}${qs}`;

    const headers: Record<string, string> = {
        Accept: 'application/json',
        Authorization: `Bearer ${serviceToken}`,
    };
    if (requestId) headers['X-Request-ID'] = requestId;

    // Signed service auth (`lib/antiphony-service-auth.ts`), riding *alongside*
    // the shared-secret bearer rather than replacing it. Antiphony verifies it
    // against the `verificationMethod` in our DID document, which it already
    // snapshots at deploy time — but until that verification ships upstream the
    // header is inert and the token is still the real credential. Null whenever
    // no signing key is provisioned, which is every environment today.
    const serviceAuth = await signAntiphonyServiceAuth({
        method,
        path,
        audienceDid: antiphonyServiceDid(),
        requestId,
    });
    if (serviceAuth) headers['X-Antiphony-Service-Auth'] = serviceAuth;
    if (opts.actingActor) headers['X-Antiphony-Acting-Actor'] = opts.actingActor;
    if (opts.actingActorDid) headers['X-Antiphony-Acting-Actor-Did'] = opts.actingActorDid;
    if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
    // Only for JSON. A multipart body must let `fetch` set Content-Type itself,
    // so it can append the generated boundary — setting it here would produce a
    // boundary-less header and the upstream parse would fail.
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

    const requestBody: BodyInit | undefined =
        opts.formData ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined);

    let upstream: Response;
    try {
        upstream = await fetch(url, {
            method,
            headers,
            body: requestBody,
            signal: AbortSignal.timeout(opts.timeoutMs ?? ANTIPHONY_TIMEOUT_MS),
        });
    } catch (err) {
        logger.error({ err, url, requestId }, '[antiphony-client] upstream fetch failed');
        return { ok: false, status: 502, message: 'Upstream service unavailable' };
    }

    const contentType = upstream.headers.get('content-type') ?? '';

    // Reading the body is a SECOND network operation and can fail on its own:
    // `fetch` resolves once the headers land, so a connection dropped mid-body
    // (or the AbortSignal firing during the read) rejects here, not above.
    // Guarded in the client rather than at each call site so every caller —
    // including the ones that never think about it — degrades to a 502 instead
    // of an unhandled throw surfacing as an opaque 500.
    let bodyText: string;
    try {
        bodyText = await upstream.text();
    } catch (err) {
        logger.error({ err, url, requestId }, '[antiphony-client] failed to read upstream body');
        return { ok: false, status: 502, message: 'Upstream service unavailable' };
    }

    // Guard against a proxy/gateway returning HTML (e.g. a 502 error page) —
    // relaying/parsing that as-is would break the envelope contract callers rely on.
    if (bodyText && !contentType.includes('application/json')) {
        logger.error(
            { url, status: upstream.status, contentType, requestId },
            '[antiphony-client] non-JSON upstream response',
        );
        return { ok: false, status: 502, message: 'Upstream returned a malformed response' };
    }

    return { ok: true, status: upstream.status, bodyText };
}

/**
 * Proxy a GET to the Antiphony platform and relay its response verbatim.
 *
 * Transparent pass-through: the upstream already returns the canonical
 * `{ success, data|error }` envelope with its own status codes (including
 * 403/404), so the BFF relays the upstream body + status rather than
 * re-deriving the contract. Auth is app-to-app (service token), not a forward
 * of the caller's bearer — see the module doc for the F1 contract.
 */
export async function proxyGetToAntiphony(
    c: Context,
    path: string,
    opts: ProxyOptions = {},
): Promise<Response> {
    const result = await fetchUpstream(c, 'GET', path, opts);
    if (!result.ok) {
        return c.json(errorEnvelope(c, result.message), result.status as ContentfulStatusCode);
    }
    return c.body(result.bodyText, result.status as ContentfulStatusCode, {
        'Content-Type': 'application/json; charset=utf-8',
    });
}

/**
 * Call the Antiphony platform (GET, POST or PATCH) and return a parsed,
 * inspectable
 * result instead of relaying straight to the client — for handlers that need
 * to branch on the response (e.g. a create-reply orchestration that resolves
 * a parent post before deciding whether to write).
 *
 * A non-2xx or `{success:false}` upstream response is NOT thrown — it comes
 * back as `{ok:false, status, errorBody}` so the caller can relay Antiphony's
 * own error message/code verbatim (the envelope contract's error shape is
 * authoritative there, not something the BFF should paraphrase).
 */
export async function callAntiphonyJson<T>(
    c: Context | null,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    opts: CallOptions = {},
): Promise<AntiphonyResult<T>> {
    const requestId = c?.get('requestId') ?? 'no-request-context';
    const result = await fetchUpstream(c, method, path, opts);
    if (!result.ok) {
        return {
            ok: false,
            status: result.status,
            errorBody: { success: false, error: { message: result.message }, requestId },
        };
    }

    let parsed: unknown;
    try {
        parsed = result.bodyText ? JSON.parse(result.bodyText) : undefined;
    } catch (err) {
        logger.error({ err, path, requestId }, '[antiphony-client] failed to parse upstream JSON');
        return {
            ok: false,
            status: 502,
            errorBody: { success: false, error: { message: 'Upstream returned a malformed response' }, requestId },
        };
    }

    if (
        result.status >= 200 &&
        result.status < 300 &&
        parsed !== null &&
        typeof parsed === 'object' &&
        (parsed as { success?: unknown }).success === true
    ) {
        return { ok: true, status: result.status, data: (parsed as { data: T }).data };
    }

    const errorBody =
        parsed !== null && typeof parsed === 'object' && 'error' in (parsed as Record<string, unknown>)
            ? (parsed as AntiphonyResult<T>['errorBody'])
            : { success: false as const, error: { message: 'Upstream request failed' }, requestId };

    return { ok: false, status: result.status, errorBody };
}

/**
 * Upload audio bytes to Antiphony and get back the canonical AT Protocol blob
 * ref to embed on a post (`{ $type:'blob', ref:{ $link:<cid> }, mimeType, size }`).
 *
 * **Antiphony owns the blob** (Stream 4 F7 decision): it hashes the bytes to a
 * CID, stores them content-addressed at `blobs/{originAppId}/{cid}` in its own
 * bucket, and serves playback through its `/api/v1/audio` proxy. The BFF never
 * persists audio bytes of its own — it brokers this one hop. Identical bytes
 * dedupe onto the same object for free.
 *
 * `actingActor` is required: Antiphony's `/audio/upload` is behind `requireAuth`,
 * which 401s a service token that asserts no acting user.
 */
export async function uploadBlobToAntiphony(
    c: Context,
    input: { file: Blob; filename: string; actingActor: string },
): Promise<AntiphonyResult<{ blob: BlobRef }>> {
    const formData = new FormData();
    // Appended as-is. The inbound `File` is already a streamable handle on the
    // bytes, so we never materialize the (up to 25MB) body as an ArrayBuffer —
    // `FormData`/`fetch` read it directly. The blob carries its own MIME type.
    formData.append('file', input.file, input.filename);

    return callAntiphonyJson<{ blob: BlobRef }>(c, 'POST', '/api/v1/audio/upload', {
        formData,
        actingActor: input.actingActor,
        timeoutMs: ANTIPHONY_UPLOAD_TIMEOUT_MS,
    });
}
