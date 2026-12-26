import type { Context } from 'hono';
import { z } from 'zod';
import {
    AntiphonyClientError,
    createAntiphonyClient,
    type AntiphonyClient,
    type GetThreadParams,
    type ListPostsParams,
    type ThreadPage,
} from '@antiphony/client';
import { XRPC_NSID } from 'shared/nsid';
import { MAX_POSTS_BATCH } from 'shared/types/audio';
import { BlobRefSchema, type BlobRef } from 'shared/types/blob';
import { SpaceKeySchema, SpaceViewSchema, type SpaceKey } from 'shared/types/spaces';
import { logger } from './logger.js';
import { signAntiphonyServiceAuth } from './antiphony-service-auth.js';
import { errorEnvelope } from './error-envelope.js';
import { antiphonyStubEnabled, stubAudioBytes, stubUpstream } from './antiphony-stub.js';
import { AntiphonyPostViewSchema, type AntiphonyPostView } from './antiphony-post-view.js';
import { isPrivatePostUri, postIdFromUri } from './space-uri.js';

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
 * `X-Antiphony-Acting-Actor` rather than forwarding the caller's own session
 * bearer. Antiphony derives `originAppId` (tenancy) from the matched token,
 * never from the request. `X-Antiphony-Acting-Actor-Did` (stamped as
 * `authorDid` on created posts) IS now sent, on the two post-creating calls —
 * see `lib/acting-identity.ts` for why only those, and why the acting actor
 * itself stays the user id rather than becoming the DID.
 *
 * Introduced early (A4 pulled forward) to proxy the two organization reads
 * — `GET /{orgId}/prompts` and `GET /slug/{slug}/profile` — that were then
 * still coupled to the legacy prompt/feed model in `apps/core-api`. That
 * arrangement is gone: core-api was deleted (Stream 4 E2), Antiphony has no
 * organizations surface (orgs are a Vox Pop app construct), and both routes
 * are now served natively — see `adapters/inbound/rest/organizations.ts`.
 * The client itself is load-bearing everywhere else: it is how the BFF reaches
 * the platform for canonical posts, replies, and audio blobs.
 *
 * **REST here, XRPC beside it.** Every helper in this file speaks Antiphony's
 * REST surface and its `{ success, data }` envelope. New Antiphony calls go
 * over XRPC instead (decided 2026-11-11) through `callAntiphonyXrpc` in
 * `antiphony-xrpc.ts`, which shares `fetchUpstream` below so the two surfaces
 * cannot drift into authenticating or failing differently. The REST calls stay
 * as they are.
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
    // repo as core-api; it stays the local default. `dev:stack` doesn't run a platform at all — it sets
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
 * The HTTP methods the BFF calls Antiphony with. `PUT` is for spaces
 * (`ensureReplySpace`); `DELETE` is for erasure (`lib/reply-deletion.ts`,
 * `lib/account-erasure.ts`).
 */
type AntiphonyMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/**
 * The code Antiphony answers a read of a deleted post with, as a `410`
 * (contract 0.10.0, its `specs/deletion.md` § 2.3). `mapClientError` turns
 * that into a `404` carrying this code, so every caller that resolves a post
 * treats a deleted one as missing without knowing about the `410`.
 */
const POST_DELETED = 'POST_DELETED';

interface ProxyOptions {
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
     * Multipart request body, for legacy binary uploads.
     * Mutually exclusive with `body` and `rawBody`. The `Content-Type` header is
     * deliberately NOT set when this is present — `fetch` must generate it itself
     * so it can append the multipart boundary.
     */
    formData?: FormData;
    /**
     * Raw binary request body, for XRPC `uploadAudio` (`Content-Type: audio/*`).
     * Mutually exclusive with `body` and `formData`.
     */
    rawBody?: { bytes: Blob; contentType: string };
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
    /**
     * True when Antiphony said the post was deleted (`410 POST_DELETED`). The
     * status is already `404` by then; this is for the one caller that needs
     * to tell "deleted" from "never existed", the reply delete route.
     */
    deleted?: boolean;
}

/**
 * What `fetchUpstream` hands back: the raw body of whatever Antiphony answered,
 * or a failure decided before any body could be read. Exported for the XRPC
 * caller (`antiphony-xrpc.ts`), which shares this funnel and only parses the
 * body differently; nothing else should need it.
 */
type UpstreamOutcome =
    | { ok: true; status: number; bodyText: string }
    | {
          ok: false;
          status: number;
          message: string;
          /**
           * True when the call ran out of its timeout budget, as opposed to
           * being refused or dropped. The REST helpers report both as a 502;
           * the XRPC caller surfaces the difference to its callers.
           */
          timedOut?: boolean;
      };

/**
 * True for the error `AbortSignal.timeout` rejects a `fetch` (or its body read)
 * with. A `DOMException` named `TimeoutError` in every runtime the BFF runs on
 * (workerd, Node 22); checked by name so it holds across realms.
 */
function isTimeout(err: unknown): boolean {
    return typeof err === 'object' && err !== null && 'name' in err && err.name === 'TimeoutError';
}

/**
 * The credentials every BFF→Antiphony call carries: the service token as the
 * bearer, the signed app-DID service-auth token beside it (when a signing key is
 * provisioned), and the acting actor / DID / idempotency assertions the caller
 * asked for. One builder so the JSON calls and the audio byte fetch
 * (`fetchAntiphonyAudio`) cannot drift into authenticating differently.
 */
async function upstreamHeaders(
    requestId: string | undefined,
    method: AntiphonyMethod,
    path: string,
    opts: CallOptions,
    accept: string,
): Promise<Record<string, string> | null> {
    const jwt = await signAntiphonyServiceAuth({
        method,
        path,
        audienceDid: antiphonyServiceDid(),
        requestId,
    });
    if (!jwt) return null;

    const headers: Record<string, string> = {
        Accept: accept,
        Authorization: `Bearer ${jwt}`,
    };
    if (requestId) headers['X-Request-ID'] = requestId;
    if (opts.actingActor) headers['X-Antiphony-Acting-Actor'] = opts.actingActor;
    if (opts.actingActorDid) headers['X-Antiphony-Acting-Actor-Did'] = opts.actingActorDid;
    if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
    return headers;
}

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

const REGISTER_TENANT_PATH = '/xrpc/dev.antiphony.tenant.register';
const DEFAULT_WEBHOOK_URL = 'https://api.voxpop.audio/api/v1/webhooks/antiphony';

function isUnregisteredTenantResponse(status: number, bodyText: string): boolean {
    return status === 403 && bodyText.includes('dev.antiphony.tenant.register');
}

function defaultRegistrationInput(): { displayName: string; webhookUrl?: string } {
    const explicit = process.env.VOXPOP_WEBHOOK_URL?.trim();
    if (explicit) {
        return { displayName: 'VoxPop', webhookUrl: explicit };
    }
    const base = process.env.VOXPOP_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '');
    if (base) {
        return base.startsWith('https://')
            ? { displayName: 'VoxPop', webhookUrl: `${base}/api/v1/webhooks/antiphony` }
            : { displayName: 'VoxPop' };
    }
    return { displayName: 'VoxPop', webhookUrl: DEFAULT_WEBHOOK_URL };
}

let pendingAutoRegister: Promise<boolean> | null = null;

async function autoRegisterWithAntiphony(requestId?: string): Promise<boolean> {
    if (pendingAutoRegister) return pendingAutoRegister;
    pendingAutoRegister = (async () => {
        const input = defaultRegistrationInput();
        logger.info(
            { requestId, webhookUrl: input.webhookUrl },
            '[antiphony-client] tenant not yet registered; auto-registering with Antiphony',
        );
        const res = await fetchUpstreamInternal(null, 'POST', REGISTER_TENANT_PATH, { body: input }, false);
        if (res.ok && res.status >= 200 && res.status < 300) {
            logger.info({ requestId }, '[antiphony-client] auto-registration succeeded');
            return true;
        }
        logger.warn(
            { requestId, status: res.status },
            '[antiphony-client] auto-registration failed',
        );
        return false;
    })().finally(() => {
        pendingAutoRegister = null;
    });
    return pendingAutoRegister;
}

/**
 * Shared fetch + auth + transport-error handling for `callAntiphonyXrpc`
 * (parses a bare XRPC body) and direct upload/registration helpers. Fail-closed
 * on a missing signing key (503), a network failure (502), or a non-JSON
 * upstream body (502, e.g. a gateway's HTML error page) — identical posture
 * regardless of which caller is asking.
 */
export async function fetchUpstream(
    c: Context | null,
    method: AntiphonyMethod,
    path: string,
    opts: CallOptions,
): Promise<UpstreamOutcome> {
    return fetchUpstreamInternal(c, method, path, opts, path !== REGISTER_TENANT_PATH);
}

async function fetchUpstreamInternal(
    c: Context | null,
    method: AntiphonyMethod,
    path: string,
    opts: CallOptions,
    allowAutoRegister: boolean,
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

    const qs = opts.forwardQuery && c ? new URL(c.req.url, 'http://localhost').search : '';
    const url = `${antiphonyBaseUrl()}${path}${qs}`;

    const headers = await upstreamHeaders(requestId, method, path, opts, 'application/json');
    if (!headers) {
        logger.error(
            { requestId },
            '[antiphony-client] APP_DID_SIGNING_KEY is unset or invalid; refusing upstream call',
        );
        return { ok: false, status: 503, message: 'Antiphony client not configured' };
    }
    // Raw binary sets its explicit MIME type; JSON sets application/json. A
    // multipart body must let `fetch` set Content-Type itself so it can append
    // the generated boundary.
    if (opts.rawBody !== undefined) headers['Content-Type'] = opts.rawBody.contentType;
    else if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

    const requestBody: BodyInit | undefined =
        opts.rawBody?.bytes ?? opts.formData ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined);

    let upstream: Response;
    try {
        upstream = await fetch(url, {
            method,
            headers,
            body: requestBody,
            redirect: 'manual',
            signal: AbortSignal.timeout(opts.timeoutMs ?? ANTIPHONY_TIMEOUT_MS),
        });
    } catch (err) {
        logger.error({ err, url, requestId }, '[antiphony-client] upstream fetch failed');
        return { ok: false, status: 502, message: 'Upstream service unavailable', timedOut: isTimeout(err) };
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
        return { ok: false, status: 502, message: 'Upstream service unavailable', timedOut: isTimeout(err) };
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

    if (allowAutoRegister && isUnregisteredTenantResponse(upstream.status, bodyText)) {
        const registered = await autoRegisterWithAntiphony(requestId);
        if (registered) {
            return fetchUpstreamInternal(c, method, path, opts, false);
        }
    }

    return { ok: true, status: upstream.status, bodyText };
}

/**
 * Build a `@antiphony/client` XRPC client with Vox Pop's fail-closed guards:
 * PII acting-actor refusal, missing-token refusal, `VOXPOP_ANTIPHONY_STUB`
 * local stubbing, signed service-auth headers, and per-call timeouts.
 */
function createVoxPopAntiphonyClient(
    c: Context | null,
    opts: { timeoutMs?: number } = {},
): AntiphonyClient {
    const requestId = c?.get('requestId') ?? 'no-request-context';
    const timeoutMs = opts.timeoutMs ?? ANTIPHONY_TIMEOUT_MS;

    const guardedFetch: typeof fetch = async (input, init) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const parsedUrl = new URL(urlStr);
        const pathWithQuery = `${parsedUrl.pathname}${parsedUrl.search}`;
        const method = ((init?.method ?? 'GET').toUpperCase() as AntiphonyMethod);

        const rawHeaders = new Headers(init?.headers);
        const actingActor = rawHeaders.get('x-antiphony-acting-actor') ?? undefined;
        const actingActorDid = rawHeaders.get('x-antiphony-acting-actor-did') ?? undefined;

        if (actingActor && looksLikePersonalIdentifier(actingActor)) {
            logger.error(
                { requestId, method, path: parsedUrl.pathname },
                '[antiphony-client] acting actor looks like a phone number or email; refusing upstream call',
            );
            return new Response(
                JSON.stringify({ error: 'InternalError', message: 'Invalid acting actor' }),
                { status: 500, headers: { 'content-type': 'application/json' } },
            );
        }

        if (antiphonyStubEnabled()) {
            let body: unknown;
            let rawBody: { bytes: Blob; contentType: string } | undefined;
            if (typeof init?.body === 'string' && rawHeaders.get('content-type')?.includes('application/json')) {
                try {
                    body = JSON.parse(init.body);
                } catch {
                    body = undefined;
                }
            } else if (init?.body instanceof ArrayBuffer) {
                const contentType = rawHeaders.get('content-type') || 'application/octet-stream';
                rawBody = { bytes: new Blob([init.body], { type: contentType }), contentType };
            }
            const stubbed = stubUpstream(c, method, pathWithQuery, {
                actingActor,
                actingActorDid,
                body,
                rawBody,
            });
            return new Response(stubbed.bodyText, {
                status: stubbed.status,
                headers: { 'content-type': 'application/json' },
            });
        }

        const authHeader = rawHeaders.get('authorization');
        const bearerJwt = authHeader?.startsWith('Bearer ')
            ? authHeader.slice('Bearer '.length).trim()
            : '';
        if (!bearerJwt) {
            logger.error(
                { requestId, method, path: parsedUrl.pathname },
                '[antiphony-client] APP_DID_SIGNING_KEY is unset or invalid; refusing upstream call',
            );
            return new Response(
                JSON.stringify({ error: 'ServiceUnavailable', message: 'Audio service not configured' }),
                { status: 503, headers: { 'content-type': 'application/json' } },
            );
        }
        rawHeaders.set('authorization', `Bearer ${bearerJwt}`);

        // `manual`: Antiphony's XRPC surface never redirects, and following one
        // would forward this app's service-auth token to wherever it pointed on
        // runtimes that keep `Authorization` across origins. A 3xx is not `ok`,
        // so the client turns it into an error. (Not `error`: workerd throws on
        // it, see the `no-fetch-redirect-error` lint rule.)
        const res = await fetch(input, {
            ...init,
            headers: rawHeaders,
            redirect: 'manual',
            signal: init?.signal ?? AbortSignal.timeout(timeoutMs),
        });

        if (res.status === 403 && parsedUrl.pathname !== REGISTER_TENANT_PATH) {
            const peek = await res.clone().text().catch(() => '');
            if (isUnregisteredTenantResponse(res.status, peek)) {
                const registered = await autoRegisterWithAntiphony(requestId);
                if (registered) {
                    const freshJwt = await signAntiphonyServiceAuth({
                        audienceDid: antiphonyServiceDid(),
                        method,
                        path: parsedUrl.pathname,
                        requestId,
                    });
                    if (freshJwt) {
                        rawHeaders.set('authorization', `Bearer ${freshJwt}`);
                    }
                    return fetch(input, {
                        ...init,
                        headers: rawHeaders,
                        redirect: 'manual',
                        signal: init?.signal ?? AbortSignal.timeout(timeoutMs),
                    });
                }
            }
        }

        return res;
    };

    return createAntiphonyClient({
        baseUrl: antiphonyBaseUrl(),
        signServiceAuth: async (op) => {
            const jwt = await signAntiphonyServiceAuth({
                audienceDid: antiphonyServiceDid(),
                method: 'POST',
                path: `/xrpc/${op.lxm}`,
                requestId,
            });
            return jwt ?? '';
        },
        fetch: guardedFetch,
    });
}

function mapClientError<T>(c: Context | null, err: unknown, path: string): AntiphonyResult<T> {
    const requestId = c?.get('requestId') ?? 'no-request-context';
    if (err instanceof AntiphonyClientError) {
        if (err.status === 410 && (err.code === 'PostDeleted' || err.code === POST_DELETED)) {
            return {
                ok: false,
                status: 404,
                deleted: true,
                errorBody: { success: false, error: { message: 'Post not found', code: POST_DELETED }, requestId },
            };
        }
        return {
            ok: false,
            status: err.status,
            errorBody: {
                success: false,
                error: { message: err.message, code: err.code },
                requestId,
            },
        };
    }
    const timedOut = isTimeout(err);
    logger.error({ err, path, requestId, timedOut }, '[antiphony-client] XRPC call failed');
    return {
        ok: false,
        status: 502,
        errorBody: {
            success: false,
            error: { message: timedOut ? 'Upstream service timed out' : 'Upstream service unavailable' },
            requestId,
        },
    };
}

/** Fetch a single post over XRPC (`dev.antiphony.audio.getPost`) via `@antiphony/client`. */
const ThreadPageSchema = z.object({
    parent: AntiphonyPostViewSchema,
    replies: z.array(AntiphonyPostViewSchema),
    cursor: z.string().nullable().optional(),
});

const DeleteSpaceResultSchema = z.object({
    deleted: z.boolean(),
});

function parseAntiphonyPayload<T>(
    c: Context | null,
    schema: z.ZodType<T>,
    raw: unknown,
    path: string,
): AntiphonyResult<T> {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
        logger.error(
            { path, requestId: c?.get('requestId') ?? 'no-request-context', issues: parsed.error.issues },
            '[antiphony-client] upstream response failed schema validation',
        );
        return {
            ok: false,
            status: 502,
            errorBody: c
                ? errorEnvelope(c, 'Unexpected response from audio service', { code: 'service_unavailable' })
                : undefined,
        };
    }
    return { ok: true, status: 200, data: parsed.data };
}

/**
 * Options of the four reads that return posts.
 *
 * ## Private prompts are hidden unless asked for
 *
 * The BFF reads Antiphony as the tenant, so Antiphony serves it every post,
 * private prompts included (`docs/decisions/private-prompts.md`). These four
 * functions therefore treat a post in a private prompt's space as one that does
 * not exist: `404`, `missing`, or left out of a page. Every route built on them
 * (public pages, embeds, exports, scoring, voicemail) is safe without knowing
 * private prompts exist, and so is the next one.
 *
 * `includePrivate` turns that off. The caller then owns the question of who may
 * see the post. `private-post-reads.test.ts` lists the only files allowed to
 * pass it.
 */
type ReadPostOptions = Pick<CallOptions, 'actingActor' | 'timeoutMs'> & { includePrivate?: boolean };

const isHidden = (post: { uri: string }, opts: ReadPostOptions): boolean =>
    opts.includePrivate !== true && isPrivatePostUri(post.uri);

/** Word for word what Antiphony answers for an id that was never a post. */
export function postNotFoundBody(c: Context | null, id: string): NonNullable<AntiphonyResult<never>['errorBody']> {
    return {
        success: false,
        error: { message: `Post not found: ${id}`, code: 'RecordNotFound' },
        requestId: c?.get('requestId') ?? 'no-request-context',
    };
}

const postNotFound = (c: Context | null, id: string): AntiphonyResult<never> => ({
    ok: false,
    status: 404,
    errorBody: postNotFoundBody(c, id),
});

export async function getAntiphonyPost(
    c: Context | null,
    id: string,
    opts: ReadPostOptions = {},
): Promise<AntiphonyResult<AntiphonyPostView>> {
    const requestId = c?.get('requestId');
    const path = `/xrpc/${XRPC_NSID.GetPost}`;
    try {
        const client = createVoxPopAntiphonyClient(c, { timeoutMs: opts.timeoutMs });
        const data = await client.getPost(id, { actor: opts.actingActor, requestId });
        const parsed = parseAntiphonyPayload(c, AntiphonyPostViewSchema, data, path);
        if (parsed.ok && parsed.data && isHidden(parsed.data, opts)) return postNotFound(c, id);
        return parsed;
    } catch (err) {
        return mapClientError(c, err, path);
    }
}

/**
 * Fetch several posts by id over XRPC (`dev.antiphony.audio.getPosts`) via
 * `@antiphony/client`, in place of one `getAntiphonyPost` per id.
 *
 * Any number of ids: they are sent `MAX_POSTS_BATCH` (25) at a time, the
 * batches in parallel. `posts` keeps the order of `ids`, a repeated id once.
 *
 * `missing` lists the ids Antiphony left out: deleted, erased, never existed,
 * or another tenant's. Antiphony leaves a post out only when it is gone, and
 * answers an error when a read fails, so a caller may prune an index on
 * `missing`. Any failed batch fails the whole call: a page with holes would
 * read as "fewer posts", which is untrue.
 *
 * A private prompt or its reply is reported `missing` too (see
 * {@link ReadPostOptions}); no index that prunes on `missing` holds one.
 */
export async function getAntiphonyPosts(
    c: Context | null,
    ids: string[],
    opts: ReadPostOptions = {},
): Promise<AntiphonyResult<{ posts: AntiphonyPostView[]; missing: string[] }>> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return { ok: true, status: 200, data: { posts: [], missing: [] } };
    const requestId = c?.get('requestId');
    const path = `/xrpc/${XRPC_NSID.GetPosts}`;
    const batches: string[][] = [];
    for (let i = 0; i < wanted.length; i += MAX_POSTS_BATCH) batches.push(wanted.slice(i, i + MAX_POSTS_BATCH));
    try {
        const client = createVoxPopAntiphonyClient(c, { timeoutMs: opts.timeoutMs });
        const pages = await Promise.all(
            batches.map((batch) => client.getPosts(batch, { actor: opts.actingActor, requestId })),
        );
        const byId = new Map<string, AntiphonyPostView>();
        for (const page of pages) {
            const parsed = parseAntiphonyPayload(c, z.object({ posts: z.array(AntiphonyPostViewSchema) }), page, path);
            if (!parsed.ok) return { ok: false, status: parsed.status, errorBody: parsed.errorBody };
            for (const post of parsed.data!.posts) {
                if (isHidden(post, opts)) continue;
                byId.set(postIdFromUri(post.uri), post);
            }
        }
        const posts: AntiphonyPostView[] = [];
        const missing: string[] = [];
        for (const id of wanted) {
            const post = byId.get(id);
            if (post) posts.push(post);
            else missing.push(id);
        }
        return { ok: true, status: 200, data: { posts, missing } };
    } catch (err) {
        return mapClientError(c, err, path);
    }
}

const ListPageSchema = z.object({
    posts: z.array(AntiphonyPostViewSchema).default([]),
    cursor: z.string().nullable().optional(),
});

/** How many pages of nothing but private posts one list call reads past. */
const MAX_HIDDEN_PAGES = 10;

/** List posts over XRPC (`dev.antiphony.audio.listPosts`) via `@antiphony/client`. */
export async function listAntiphonyPosts(
    c: Context | null,
    params: ListPostsParams = {},
    opts: ReadPostOptions = {},
): Promise<AntiphonyResult<{ items: AntiphonyPostView[]; nextCursor: string | null }>> {
    const requestId = c?.get('requestId');
    const path = `/xrpc/${XRPC_NSID.ListPosts}`;
    try {
        const client = createVoxPopAntiphonyClient(c, { timeoutMs: opts.timeoutMs });
        const fetchPage = async (cursor: string | undefined) => {
            const data = await client.listPosts({ ...params, cursor }, { actor: opts.actingActor, requestId });
            return parseAntiphonyPayload(c, ListPageSchema, data, path);
        };
        // A page can hold nothing but private posts. Handing that back as an
        // empty page with a cursor reads as "no posts" to a client that only
        // looks at the items, so look further, within reason.
        let cursor = params.cursor;
        for (let page = 1; ; page++) {
            const parsed = await fetchPage(cursor);
            if (!parsed.ok) return { ok: false, status: parsed.status, errorBody: parsed.errorBody };
            const { posts, cursor: next } = parsed.data!;
            const items = posts.filter((post) => !isHidden(post, opts));
            const allHidden = items.length === 0 && posts.length > 0;
            if (!allHidden || !next || page >= MAX_HIDDEN_PAGES) {
                return { ok: true, status: 200, data: { items, nextCursor: next ?? null } };
            }
            cursor = next;
        }
    } catch (err) {
        return mapClientError(c, err, path);
    }
}

/** Fetch a post's reply thread over XRPC (`dev.antiphony.audio.getThread`) via `@antiphony/client`. */
export async function getAntiphonyThread(
    c: Context | null,
    params: GetThreadParams,
    opts: ReadPostOptions = {},
): Promise<AntiphonyResult<ThreadPage>> {
    const requestId = c?.get('requestId');
    const path = `/xrpc/${XRPC_NSID.GetThread}`;
    try {
        const client = createVoxPopAntiphonyClient(c, { timeoutMs: opts.timeoutMs });
        const data = await client.getThread(params, { actor: opts.actingActor, requestId });
        const parsed = parseAntiphonyPayload(c, ThreadPageSchema, data, path);
        if (!parsed.ok) return { ok: false, status: parsed.status, errorBody: parsed.errorBody };
        const { parent, replies, cursor } = parsed.data!;
        if (isHidden(parent, opts)) return postNotFound(c, params.id);
        const visible = { parent, cursor, replies: replies.filter((reply) => !isHidden(reply, opts)) };
        return { ok: true, status: 200, data: visible as unknown as ThreadPage };
    } catch (err) {
        return mapClientError(c, err, path);
    }
}

/** Fetch a space over XRPC (`dev.antiphony.space.getSpace`) via `@antiphony/client`. */
export async function getAntiphonySpace(
    c: Context | null,
    params: { type: string; skey: string; authority?: string },
    opts: Pick<CallOptions, 'timeoutMs'> = {},
): Promise<AntiphonyResult<unknown>> {
    const requestId = c?.get('requestId');
    const path = `/xrpc/${XRPC_NSID.GetSpace}`;
    try {
        const client = createVoxPopAntiphonyClient(c, { timeoutMs: opts.timeoutMs });
        const data = await client.getSpace(params, { requestId });
        return parseAntiphonyPayload(c, SpaceViewSchema, data, path);
    } catch (err) {
        return mapClientError(c, err, path);
    }
}

/** Create or update a space over XRPC (`dev.antiphony.space.putSpace`) via `@antiphony/client`. */
export async function putAntiphonySpace(
    c: Context | null,
    input: Parameters<AntiphonyClient['putSpace']>[0],
    opts: Pick<CallOptions, 'timeoutMs'> = {},
): Promise<AntiphonyResult<unknown>> {
    const requestId = c?.get('requestId');
    const path = `/xrpc/${XRPC_NSID.PutSpace}`;
    try {
        const client = createVoxPopAntiphonyClient(c, { timeoutMs: opts.timeoutMs });
        const data = await client.putSpace(input, { requestId });
        return parseAntiphonyPayload(c, SpaceViewSchema, data, path);
    } catch (err) {
        return mapClientError(c, err, path);
    }
}

/** Delete an empty space over XRPC (`dev.antiphony.space.deleteSpace`) via `@antiphony/client`. */
export async function deleteAntiphonySpace(
    c: Context | null,
    input: Parameters<AntiphonyClient['deleteSpace']>[0],
    opts: Pick<CallOptions, 'timeoutMs'> = {},
): Promise<AntiphonyResult<{ deleted: boolean }>> {
    const requestId = c?.get('requestId');
    const path = `/xrpc/${XRPC_NSID.DeleteSpace}`;
    try {
        const client = createVoxPopAntiphonyClient(c, { timeoutMs: opts.timeoutMs });
        const data = await client.deleteSpace(input, { requestId });
        return parseAntiphonyPayload(c, DeleteSpaceResultSchema, data, path);
    } catch (err) {
        return mapClientError(c, err, path);
    }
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
 *
 * `space` stores the blob privately in that space (Antiphony contract 0.8.0):
 * it then plays only from signed, expiring URLs, and only a post in the same
 * space may embed it. **The first upload of a CID decides its visibility**, so
 * reply audio has to name its prompt's reply space here, at upload, not later
 * at reply creation. Build it with `replySpaceForParent` (`lib/reply-space.ts`).
 */
const UploadAudioOutputSchema = z.object({
    blob: BlobRefSchema,
    space: SpaceKeySchema.optional(),
});

const UploadXrpcErrorSchema = z.object({
    error: z.string().min(1),
    message: z.string().optional(),
});

export async function uploadBlobToAntiphony(
    c: Context,
    input: {
        file: Blob;
        filename: string;
        actingActor: string;
        contentType?: string;
        space?: SpaceKey;
        remoteSpace?: string;
    },
): Promise<AntiphonyResult<{ blob: BlobRef; space?: SpaceKey }>> {
    const query = new URLSearchParams();
    if (input.remoteSpace) {
        query.set('remoteSpace', input.remoteSpace);
    } else if (input.space) {
        query.set('spaceType', input.space.type);
        query.set('skey', input.space.skey);
    }
    const qs = query.toString();
    const path = `/xrpc/${XRPC_NSID.UploadAudio}${qs ? `?${qs}` : ''}`;

    const outcome = await fetchUpstream(c, 'POST', path, {
        rawBody: {
            bytes: input.file,
            contentType: input.contentType || input.file.type || 'application/octet-stream',
        },
        actingActor: input.actingActor,
        timeoutMs: ANTIPHONY_UPLOAD_TIMEOUT_MS,
    });

    if (!outcome.ok) {
        return { ok: false, status: outcome.status, errorBody: errorEnvelope(c, outcome.message) };
    }

    let parsed: unknown;
    try {
        parsed = outcome.bodyText ? JSON.parse(outcome.bodyText) : undefined;
    } catch {
        return { ok: false, status: 502, errorBody: errorEnvelope(c, 'Upstream returned invalid JSON') };
    }

    if (outcome.status < 200 || outcome.status >= 300) {
        const errBody = UploadXrpcErrorSchema.safeParse(parsed);
        const message = errBody.success ? (errBody.data.message ?? errBody.data.error) : 'Upstream request failed';
        return { ok: false, status: outcome.status, errorBody: errorEnvelope(c, message) };
    }

    const validated = UploadAudioOutputSchema.safeParse(parsed);
    if (!validated.success) {
        return { ok: false, status: 502, errorBody: errorEnvelope(c, 'Upstream returned invalid upload response') };
    }

    return { ok: true, status: outcome.status, data: validated.data };
}

// ─── Audio bytes ────────────────────────────────────────────────────────────

/**
 * Audio byte reads get their own budget, between the metadata timeout and the
 * upload one: up to 25MB coming back, but nothing is being stored. The signal
 * stays attached to the body, so it bounds the whole stream, not only the time
 * to headers.
 */
const ANTIPHONY_AUDIO_TIMEOUT_MS = 30_000;

/**
 * A blob reference in Antiphony's content-addressed namespace,
 * `blobs/{originAppId}/{cid}`. `originAppId` is an AT Protocol DID (e.g.
 * `did:web:did.voxpop.audio`, `did:plc:...`) or a legacy slug (`voxpop`).
 * Mirrors Antiphony's `blobObjectPath` / `isSafeTenantSegment` rules: allows
 * `:`, `.`, and `%` in the tenant segment while rejecting traversal (`..`),
 * leading/trailing dots, and extra slashes.
 */
const BLOB_PATH = /^blobs\/([A-Za-z0-9._:%-]+)\/([A-Za-z0-9_-]+)$/;

/** The blob an `AudioEmbedView.url` names: what `fetchAntiphonyAudio` reads. */
export interface AntiphonyAudioSource {
    /** `blobs/{originAppId}/{cid}`, for logs. */
    blobPath: string;
    /** The content address `getAudio` takes. */
    cid: string;
}

/**
 * The blob an `AudioEmbedView.url` names, or null when the URL is not one of
 * Antiphony's audio-proxy URLs.
 *
 * Since contract `0.5.0` that URL is `…/api/v1/audio?url=blobs/{app}/{cid}`.
 * It is read here for its CID, and only for that: `embed.url` is RESOLVED to
 * the processed variant (trimmed, denoised), so its CID names the audio a
 * listener actually hears, which the record's original blob ref does not.
 *
 * Nothing else in the URL is used. The host is thrown away (the read dials the
 * BFF's own configured Antiphony base), and a playback signature on audio in a
 * space (`exp` + `sig`) is ignored: that signature is for the browser that
 * plays the audio, and the BFF reads bytes with its own service auth instead
 * (`dev.antiphony.audio.getAudio`, Antiphony contract 0.12.2). A legacy
 * signed-storage URL (pre-0.5.0) is not an Antiphony path and comes back null.
 */
export function antiphonyAudioSource(embedUrl: string): AntiphonyAudioSource | null {
    let url: URL;
    try {
        url = new URL(embedUrl);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (!url.pathname.endsWith('/api/v1/audio')) return null;
    const blobPath = url.searchParams.get('url');
    const match = blobPath ? BLOB_PATH.exec(blobPath) : null;
    if (!blobPath || !match) return null;
    const tenant = match[1];
    if (tenant.includes('..') || tenant.startsWith('.') || tenant.endsWith('.')) return null;
    return { blobPath, cid: match[2] };
}

/**
 * Upstream audio MIME types the BFF will relay. Anything else — an HTML error
 * page from a gateway, a JSON envelope, `application/octet-stream` — is refused
 * rather than served from the BFF's origin under whatever type it claimed.
 * `video/webm` and `video/mp4` are here because `MediaRecorder` labels
 * audio-only recordings with them in some browsers.
 */
function isRelayableAudioType(contentType: string): boolean {
    const mime = contentType.split(';', 1)[0].trim().toLowerCase();
    return mime.startsWith('audio/') || mime === 'video/webm' || mime === 'video/mp4';
}

/**
 * Pass `body` through, erroring the stream once more than `maxBytes` have gone
 * by. The backstop for an upstream that sends no `Content-Length`: headers are
 * already on the wire by then, so the client sees a truncated body (a rejected
 * `arrayBuffer()`) rather than a clean status, which is acceptable for a limit
 * no stored prompt should reach — uploads are capped at the same size.
 */
function capBytes(body: ReadableStream<Uint8Array>, maxBytes: number): ReadableStream<Uint8Array> {
    let seen = 0;
    return body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                seen += chunk.byteLength;
                if (seen > maxBytes) {
                    controller.error(new Error(`Upstream audio exceeded ${maxBytes} bytes`));
                    return;
                }
                controller.enqueue(chunk);
            },
        }),
    );
}

type AntiphonyAudioResult =
    | {
          ok: true;
          body: ReadableStream<Uint8Array>;
          contentType: string;
          /** The upstream's declared length, when it sent one. */
          contentLength: number | null;
      }
    | { ok: false; status: 404 | 502 | 503; code: string; message: string };

interface FetchAntiphonyAudioOptions {
    /** The viewer, asserted as the acting actor (Antiphony rate-limits per actor). */
    actingActor: string;
    /** Refuse, or truncate, anything larger. Omit for no cap. */
    maxBytes?: number;
    /** A rendition instead of the stored bytes. May build it on first request. */
    format?: 'mp3';
    /** A single `bytes=start-end` range. `bytes=0-0` is a cheap probe. */
    range?: string;
    timeoutMs?: number;
}

/**
 * Read one stored blob's bytes from Antiphony, as this app:
 * `dev.antiphony.audio.getAudio` with this app's signed service auth, through
 * the same guarded client as every other XRPC call (`createVoxPopAntiphonyClient`).
 *
 * Audio in a space and public audio are read the same way. Antiphony scopes the
 * read to this app's tenancy, so the CID can't reach another tenant's audio, and
 * because the request carries our service auth rather than a playback
 * signature, no credential minted for a browser is ever carried server-side.
 *
 * The bytes come to the BFF, never to a browser directly: callers stream them
 * on under their own headers.
 */
export async function fetchAntiphonyAudio(
    c: Context | null,
    source: AntiphonyAudioSource,
    opts: FetchAntiphonyAudioOptions,
): Promise<AntiphonyAudioResult> {
    const requestId = c?.get('requestId');
    const { blobPath, cid } = source;
    const notFound = { ok: false, status: 404, code: 'AUDIO_NOT_FOUND', message: 'Audio not found' } as const;
    const unavailable = {
        ok: false,
        status: 502,
        code: 'UPSTREAM_UNAVAILABLE',
        message: "Couldn't load this audio",
    } as const;

    // Same fail-closed PII check as `fetchUpstream`, and for the same reason:
    // the acting actor is an opaque uid, never a phone number or an email.
    if (looksLikePersonalIdentifier(opts.actingActor)) {
        logger.error({ requestId }, '[antiphony-client] acting actor looks like a phone number or email; refusing audio fetch');
        return unavailable;
    }

    // Local dev: `dev:stack` runs no Antiphony, so serve a generated tone for
    // any well-formed blob. Inert unless VOXPOP_ANTIPHONY_STUB=true.
    if (antiphonyStubEnabled()) {
        const bytes = stubAudioBytes();
        return {
            ok: true,
            body: new Blob([bytes]).stream(),
            contentType: 'audio/wav',
            contentLength: bytes.byteLength,
        };
    }

    let upstream: Response;
    try {
        const client = createVoxPopAntiphonyClient(c, { timeoutMs: opts.timeoutMs ?? ANTIPHONY_AUDIO_TIMEOUT_MS });
        upstream = await client.getAudio(
            { cid, ...(opts.format ? { format: opts.format } : {}), ...(opts.range ? { range: opts.range } : {}) },
            { actor: opts.actingActor, requestId },
        );
    } catch (err) {
        if (err instanceof AntiphonyClientError) {
            if (err.status === 404) return notFound;
            if (err.status === 503 && err.code === 'ServiceUnavailable') {
                // The guarded fetch's answer when there is no key to sign with.
                return { ok: false, status: 503, code: 'UPSTREAM_NOT_CONFIGURED', message: 'Antiphony client not configured' };
            }
            logger.error({ status: err.status, code: err.code, blobPath, requestId }, '[antiphony-client] audio fetch refused');
            return unavailable;
        }
        logger.error({ err, blobPath, requestId, timedOut: isTimeout(err) }, '[antiphony-client] audio fetch failed');
        return unavailable;
    }

    const fail = async (result: Exclude<AntiphonyAudioResult, { ok: true }>, log: Record<string, unknown>) => {
        await upstream.body?.cancel().catch(() => undefined);
        logger.error({ ...log, blobPath, status: upstream.status, requestId }, '[antiphony-client] audio fetch refused');
        return result;
    };

    if (!upstream.body) return fail(unavailable, {});

    const contentType = upstream.headers.get('content-type') ?? '';
    if (!isRelayableAudioType(contentType)) return fail(unavailable, { contentType });

    // A declared length only describes the bytes we will send on when nothing
    // was content-decoded on the way in: `fetch` inflates a gzip'd body but
    // leaves the compressed `Content-Length` header, and relaying that would
    // promise the client fewer bytes than arrive. The stream cap still applies.
    const encoding = upstream.headers.get('content-encoding');
    const declared = !encoding || encoding === 'identity' ? upstream.headers.get('content-length') : null;
    const contentLength = declared && /^\d+$/.test(declared) ? Number(declared) : null;
    if (opts.maxBytes !== undefined && contentLength !== null && contentLength > opts.maxBytes) {
        // 502, not 413: nothing about the *request* was too large. The upstream
        // offered more than this service will relay, which is an upstream fault
        // from the caller's side of the wire.
        return fail(
            { ok: false, status: 502, code: 'AUDIO_TOO_LARGE', message: 'This audio is too large to load' },
            { contentLength },
        );
    }

    const body = opts.maxBytes === undefined ? upstream.body : capBytes(upstream.body, opts.maxBytes);
    return { ok: true, body, contentType, contentLength };
}

/**
 * Self-register VoxPop's app DID (`did:web:did.voxpop.audio`) with Antiphony
 * via `POST /xrpc/dev.antiphony.tenant.register`, authenticated with an
 * ATProto inter-service JWT signed by `APP_DID_SIGNING_KEY`.
 */
export async function registerWithAntiphony(
    c: Context | null,
    input: { displayName?: string; webhookUrl?: string } = {},
): Promise<UpstreamOutcome> {
    return fetchUpstream(c, 'POST', '/xrpc/dev.antiphony.tenant.register', {
        body: input,
    });
}
