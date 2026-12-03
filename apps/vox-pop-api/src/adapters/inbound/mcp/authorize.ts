import { Hono } from 'hono';
import type {
    AuthRequest,
    ConsentDescription,
    OAuthHelpers,
} from '@cloudflare/workers-oauth-provider';
import {
    AUTH_ERROR_MESSAGES,
    createAtprotoAuth,
    type AtprotoAuth,
    type AuthStore,
    type AuthorizeResult,
    type SignInErrorEvent,
    type SignInEvent,
} from '@bbthorson/atproto-cf-auth/server';
import { z } from 'zod';
import {
    deleteOAuthState,
    findUserByDid,
    getAccountBlock,
    readOAuthState,
    writeOAuthState,
} from '../../../lib/ports/bindings.js';
import { logger } from '../../../lib/logger.js';
import { MCP_SCOPES, grantUserId, oauthApi } from './oauth.js';
import { dashboardBaseUrl } from './pii.js';

/**
 * MCP OAuth consent and AT Protocol identity-proof routes, mounted at `/oauth`.
 *
 * Plain Hono router (not `OpenAPIHono`), so it contributes nothing to
 * `openapi.json` / `openapi.public.json` by construction.
 *
 * Flow (adapted from `bbthorson/cotidal`'s `authorize.server.ts`, simplified
 * because read-only Vox Pop MCP runs `@bbthorson/atproto-cf-auth` in pure
 * `mode: 'identity'` — no PDS session is ever kept):
 *
 *   1. `GET  /oauth/authorize`  — validates the assistant's OAuth request via
 *      `workers-oauth-provider`, issues a browser-bound consent handle, and
 *      renders a script-free HTML consent page.
 *   2. `POST /oauth/authorize`  — Deny returns `access_denied`. Allow calls
 *      `oauth.beginUpstream(...)` (binding the upstream `state` to the browser
 *      via a `__Host-` cookie) and starts AT Protocol OAuth with
 *      `context: { upstreamState }`.
 *   3. `GET  /oauth/callback`   — `@bbthorson/atproto-cf-auth` verifies the
 *      creator's DID and immediately revokes the upstream AT-Proto tokens.
 *      `onSignIn` finishes the upstream leg via `oauth.finishUpstream(...)`,
 *      verifies the DID belongs to an existing active Vox Pop creator
 *      (`findUserByDid`, no auto-provisioning), and completes the OAuth grant
 *      with sealed `props: { did }`.
 *   4. `GET  /oauth/client-metadata.json` — AT Protocol OAuth client metadata
 *      served by `@bbthorson/atproto-cf-auth`.
 */

const OAUTH_BASE_PATH = '/oauth';

const UpstreamFlowContextSchema = z.object({
    upstreamState: z.string().min(1),
});

export interface ConsentPageView {
    kind: 'consent';
    details: ConsentDescription;
    consent: string;
    error: string | null;
    handle: string;
    headers: Headers;
}

export interface RefusedPageView {
    kind: 'refused';
    message: string;
    status?: 400 | 403;
}

export type AuthorizeView = ConsentPageView | RefusedPageView;

/** Minimal collaborator interface so the consent flow can be unit-tested cleanly. */
export interface AtprotoIdentityStarter {
    authorize(
        request: Request,
        input: { handle: string; context: { upstreamState: string } },
    ): Promise<AuthorizeResult>;
}

/** Local Postgres-backed `AuthStore` for `@bbthorson/atproto-cf-auth`. */
function postgresAtprotoStore(): AuthStore {
    return {
        async get(key) {
            const lookup = await readOAuthState(key);
            if (lookup.status !== 'found') return undefined;
            return typeof lookup.state === 'string' ? lookup.state : undefined;
        },
        async set(key, value) {
            await writeOAuthState(key, value);
        },
        async delete(key) {
            await deleteOAuthState(key);
        },
    };
}

function redirectResponse(location: string, headers = new Headers()): Response {
    headers.set('Location', location);
    headers.set('Cache-Control', 'no-store');
    return new Response(null, { status: 302, headers });
}

function buildErrorRedirect(authRequest: AuthRequest, error: string): string {
    const url = new URL(authRequest.redirectUri);
    url.searchParams.set('error', error);
    if (authRequest.state) url.searchParams.set('state', authRequest.state);
    return url.toString();
}

function refusedFromError(error: unknown): Response | RefusedPageView {
    if (
        error instanceof Error &&
        error.name === 'AuthorizationError' &&
        'description' in error &&
        typeof (error as { description?: unknown }).description === 'string'
    ) {
        const redirectTo = (error as { redirectTo?: unknown }).redirectTo;
        if (typeof redirectTo === 'string' && redirectTo) return redirectResponse(redirectTo);
        return { kind: 'refused', message: (error as { description: string }).description, status: 400 };
    }
    throw error;
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function htmlResponse(html: string, status: 200 | 400 | 403 = 200, headers = new Headers()): Response {
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.set('Cache-Control', 'no-store');
    headers.set('X-Frame-Options', 'DENY');
    headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
    return new Response(html, { status, headers });
}

/** Render the script-free HTML consent page. */
export function renderConsentHtml(view: ConsentPageView): string {
    const clientName = escapeHtml(view.details.clientName || 'An assistant');
    const redirectHost = escapeHtml(view.details.redirectHost || view.details.redirectUri);
    const unverifiedBadge = !view.details.clientDomain
        ? '<span class="badge">Unverified client</span>'
        : `<span class="badge">${escapeHtml(view.details.clientDomain)}</span>`;
    const loopbackWarning = view.details.redirectIsLoopback
        ? '<p class="warn">This client redirects to a local application on your computer.</p>'
        : '';
    const errorBlock = view.error
        ? `<p class="error" role="alert">${escapeHtml(view.error)}</p>`
        : '';

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect to Vox Pop</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #faf9f6; color: #1c1917; margin: 0; padding: 2rem 1rem; }
  main { max-width: 28rem; margin: 0 auto; background: #fff; border: 1px solid #e7e5e4; border-radius: 12px; padding: 1.5rem; }
  h1 { font-size: 1.25rem; margin: 0 0 0.5rem; }
  p { line-height: 1.5; margin: 0.75rem 0; color: #44403c; }
  ul { padding-left: 1.25rem; margin: 0.75rem 0; color: #44403c; }
  li { margin: 0.25rem 0; }
  .badge { display: inline-block; font-size: 0.75rem; background: #fef3c7; color: #92400e; padding: 0.125rem 0.5rem; border-radius: 999px; margin-left: 0.5rem; vertical-align: middle; }
  .warn { background: #fffbeb; border: 1px solid #fde68a; color: #92400e; padding: 0.625rem 0.75rem; border-radius: 8px; font-size: 0.875rem; }
  .error { background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; padding: 0.625rem 0.75rem; border-radius: 8px; font-size: 0.875rem; }
  label { display: block; font-size: 0.875rem; font-weight: 600; margin-top: 1rem; }
  input[type="text"] { width: 100%; box-sizing: border-box; margin-top: 0.375rem; padding: 0.625rem 0.75rem; border: 1px solid #d6d3d1; border-radius: 8px; font-size: 1rem; }
  .actions { display: flex; gap: 0.75rem; margin-top: 1.25rem; }
  button { flex: 1; padding: 0.625rem 1rem; border-radius: 8px; font-size: 0.9375rem; font-weight: 600; cursor: pointer; border: 1px solid transparent; }
  .allow { background: #1c1917; color: #fff; }
  .deny { background: #fff; color: #44403c; border-color: #d6d3d1; }
  code { font-size: 0.875em; background: #f5f5f4; padding: 0.1rem 0.3rem; border-radius: 4px; }
</style>
</head>
<body>
<main>
  <h1>${clientName}${unverifiedBadge}</h1>
  <p>wants read-only access to your Vox Pop workspace and will return to <code>${redirectHost}</code>.</p>
  ${loopbackWarning}
  <ul>
    <li>List your prompts and reply counts</li>
    <li>Search and read reply transcripts, scores, and your notes</li>
    <li>Read listener history (phone numbers and emails are never shared)</li>
    <li>Cannot create prompts, edit notes, archive replies, or send messages</li>
  </ul>
  ${errorBlock}
  <form method="post" action="/oauth/authorize">
    <input type="hidden" name="consent" value="${escapeHtml(view.consent)}">
    <label for="handle">Your Bluesky / AT Protocol handle</label>
    <input id="handle" name="handle" type="text" autocomplete="username" placeholder="you.bsky.social" value="${escapeHtml(view.handle)}" required>
    <div class="actions">
      <button class="deny" type="submit" name="decision" value="deny" formnovalidate>Deny</button>
      <button class="allow" type="submit" name="decision" value="allow">Sign in &amp; allow</button>
    </div>
  </form>
</main>
</body>
</html>`;
}

export function renderRefusedHtml(message: string): string {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Authorization unavailable — Vox Pop</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #faf9f6; color: #1c1917; margin: 0; padding: 2rem 1rem; }
  main { max-width: 28rem; margin: 0 auto; background: #fff; border: 1px solid #e7e5e4; border-radius: 12px; padding: 1.5rem; }
  h1 { font-size: 1.25rem; margin: 0 0 0.5rem; }
  p { line-height: 1.5; color: #44403c; }
</style>
</head>
<body>
<main>
  <h1>Cannot connect assistant</h1>
  <p>${escapeHtml(message)}</p>
</main>
</body>
</html>`;
}

async function consentFor(
    authRequest: AuthRequest,
    oauth: OAuthHelpers,
    error: string | null = null,
    typed = '',
): Promise<ConsentPageView> {
    const details = await oauth.describeConsent(authRequest);
    const { handle, headers } = await oauth.beginConsent(authRequest);
    return {
        kind: 'consent',
        details,
        consent: handle,
        error,
        handle: typed,
        headers,
    };
}

/** GET `/oauth/authorize`. */
export async function showMcpConsent(
    request: Request,
    oauth: OAuthHelpers,
): Promise<Response | AuthorizeView> {
    try {
        return await consentFor(await oauth.parseAuthRequest(request), oauth);
    } catch (err) {
        return refusedFromError(err);
    }
}

/** POST `/oauth/authorize`. */
export async function decideMcpConsent(
    request: Request,
    oauth: OAuthHelpers,
    signIn: AtprotoIdentityStarter,
): Promise<Response | AuthorizeView> {
    const form = await request.formData();
    const consent = String(form.get('consent') ?? '');

    try {
        if (form.get('decision') !== 'allow') {
            const denied = await oauth.denyConsent(request, consent);
            return new Response(null, { status: 302, headers: denied.headers });
        }

        const pending = await oauth.approveConsent(request, consent, {
            scope: [MCP_SCOPES.read],
        });
        const authRequest = pending.request;

        const handle = String(form.get('handle') ?? '').trim();
        if (!handle) {
            return consentFor(
                authRequest,
                oauth,
                'Enter your Bluesky or AT Protocol handle to continue.',
            );
        }

        const upstream = await oauth.beginUpstream(authRequest, {
            data: { startedAt: Date.now() },
            headers: pending.headers,
        });
        const started = await signIn.authorize(request, {
            handle,
            context: { upstreamState: upstream.state },
        });
        if (!started.ok) {
            return consentFor(
                authRequest,
                oauth,
                AUTH_ERROR_MESSAGES[started.error] ?? 'Could not start sign-in. Check your handle and try again.',
                handle,
            );
        }
        for (const cookie of started.cookies) {
            upstream.headers.append('Set-Cookie', cookie);
        }
        return redirectResponse(started.url, upstream.headers);
    } catch (err) {
        return refusedFromError(err);
    }
}

/**
 * Finish the OAuth grant after `@bbthorson/atproto-cf-auth` has verified the
 * creator's DID in identity mode.
 */
export async function finishMcpSignIn(
    event: Pick<SignInEvent, 'user' | 'request' | 'flow'>,
    oauth: OAuthHelpers,
): Promise<Response> {
    const parsedCtx = UpstreamFlowContextSchema.safeParse(event.flow.context);
    if (!parsedCtx.success) {
        return htmlResponse(renderRefusedHtml('Sign-in state was missing or expired. Please try connecting again.'), 400);
    }

    // `workers-oauth-provider`'s `finishUpstream` reads `state` from the URL
    // query string and verifies the browser-bound `__Host-` cookie on `request`.
    const upstreamUrl = new URL(event.request.url);
    upstreamUrl.searchParams.set('state', parsedCtx.data.upstreamState);
    const upstreamReq = new Request(upstreamUrl.toString(), { headers: event.request.headers });

    let resumed;
    try {
        resumed = await oauth.finishUpstream(upstreamReq);
    } catch (err) {
        const result = refusedFromError(err);
        if (result instanceof Response) return result;
        return htmlResponse(renderRefusedHtml(result.message), result.status ?? 400);
    }

    const { request: authRequest, headers } = resumed;
    const { did, handle } = event.user;

    // Strict lookup — never auto-provision a Vox Pop account from an MCP login.
    const uid = await findUserByDid(did);
    if (!uid) {
        return htmlResponse(
            renderRefusedHtml(
                `No Vox Pop account is linked to ${handle || did}. Sign in at ${dashboardBaseUrl()} first, then reconnect your assistant.`,
            ),
            403,
            headers,
        );
    }

    const block = await getAccountBlock(uid);
    if (block) {
        return htmlResponse(
            renderRefusedHtml('This Vox Pop account is currently disabled.'),
            403,
            headers,
        );
    }

    const { redirectTo } = await oauth.completeAuthorization({
        request: authRequest,
        userId: grantUserId(did),
        metadata: { handle: handle ?? null },
        scope: [MCP_SCOPES.read],
        props: { did },
    });
    return redirectResponse(redirectTo, headers);
}

function getMcpAtprotoAuth(oauth: OAuthHelpers): AtprotoAuth {
    const baseSecret = process.env.MCP_ATPROTO_SECRET || process.env.SESSION_JWT_PRIVATE_KEY;
    if (!baseSecret) {
        throw new Error('MCP_ATPROTO_SECRET or SESSION_JWT_PRIVATE_KEY must be set for MCP AT Proto sign-in');
    }
    return createAtprotoAuth({
        appName: 'Vox Pop',
        store: postgresAtprotoStore(),
        secret: `atproto-cf-auth-mcp:${baseSecret}`,
        basePath: OAUTH_BASE_PATH,
        mode: 'identity',
        signUpServers: [],
        onSignIn: (event) => finishMcpSignIn(event, oauth),
        onSignInError: ({ code, cause, request, flow }: SignInErrorEvent) => {
            if (cause) logger.warn({ err: cause, code }, '[mcp-oauth] AT Proto callback failed');
            const parsedCtx = UpstreamFlowContextSchema.safeParse(flow?.context);
            if (parsedCtx.success) {
                const upstreamUrl = new URL(request.url);
                upstreamUrl.searchParams.set('state', parsedCtx.data.upstreamState);
                const upstreamReq = new Request(upstreamUrl.toString(), { headers: request.headers });
                return oauth
                    .finishUpstream(upstreamReq)
                    .then(({ request: authRequest, headers }) =>
                        redirectResponse(buildErrorRedirect(authRequest, 'access_denied'), headers),
                    )
                    .catch(() =>
                        htmlResponse(renderRefusedHtml('Sign-in was cancelled or expired. Please try again.'), 400),
                    );
            }
            return htmlResponse(renderRefusedHtml('Sign-in was cancelled or expired. Please try again.'), 400);
        },
    });
}

function toViewResponse(result: Response | AuthorizeView): Response {
    if (result instanceof Response) return result;
    if (result.kind === 'refused') {
        return htmlResponse(renderRefusedHtml(result.message), result.status ?? 400);
    }
    return htmlResponse(renderConsentHtml(result), 200, result.headers);
}

const app = new Hono();

app.get('/authorize', async (c) => {
    const oauth = await oauthApi(new URL(c.req.url), c.env as Record<string, unknown> | undefined);
    if (!oauth) return c.text('Not found', 404);
    return toViewResponse(await showMcpConsent(c.req.raw, oauth));
});

app.post('/authorize', async (c) => {
    const oauth = await oauthApi(new URL(c.req.url), c.env as Record<string, unknown> | undefined);
    if (!oauth) return c.text('Not found', 404);
    const auth = getMcpAtprotoAuth(oauth);
    return toViewResponse(
        await decideMcpConsent(c.req.raw, oauth, {
            authorize: (req, input) => auth.authorize(req, { handle: input.handle, context: input.context }),
        }),
    );
});

app.get('/callback', async (c) => {
    const oauth = await oauthApi(new URL(c.req.url), c.env as Record<string, unknown> | undefined);
    if (!oauth) return c.text('Not found', 404);
    const auth = getMcpAtprotoAuth(oauth);
    const res = await auth.handle(c.req.raw);
    return res ?? c.text('Not found', 404);
});

app.get('/client-metadata.json', async (c) => {
    const oauth = await oauthApi(new URL(c.req.url), c.env as Record<string, unknown> | undefined);
    if (!oauth) return c.text('Not found', 404);
    const auth = getMcpAtprotoAuth(oauth);
    const res = await auth.handle(c.req.raw);
    return res ?? c.text('Not found', 404);
});

export const mcpOAuthRoute = app;
