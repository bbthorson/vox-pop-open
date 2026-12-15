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

interface ConsentPageView {
    kind: 'consent';
    details: ConsentDescription;
    consent: string;
    error: string | null;
    handle: string;
    headers: Headers;
}

interface RefusedPageView {
    kind: 'refused';
    message: string;
    status?: 400 | 403;
}

type AuthorizeView = ConsentPageView | RefusedPageView;

/** Minimal collaborator interface so the consent flow can be unit-tested cleanly. */
interface AtprotoIdentityStarter {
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

function htmlResponse(html: string, status: 200 | 400 | 403 | 503 = 200, headers = new Headers()): Response {
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.set('Cache-Control', 'no-store');
    headers.set('X-Frame-Options', 'DENY');
    // Deliberately omit `form-action 'self'`: Chromium/Safari enforce `form-action`
    // across 302 redirects from `<form method="post">`, which silently blocks
    // redirecting to external AT Protocol PDSes (Allow) and MCP client callbacks (Deny).
    headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    return new Response(html, { status, headers });
}

const VOX_POP_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="28" height="28" aria-hidden="true">
  <rect width="64" height="64" rx="14" fill="currentColor"/>
  <circle cx="32" cy="19" r="10" fill="white"/>
  <circle cx="32" cy="45" r="8" fill="none" stroke="white" stroke-width="4"/>
</svg>`;

function renderBrandedShell(title: string, bodyHtml: string): string {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#d13610" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#14110f" media="(prefers-color-scheme: dark)">
<title>${escapeHtml(title)} — Vox Pop</title>
<style>
  :root {
    --bg: hsl(36 30% 99%);
    --fg: hsl(20 20% 14%);
    --card: hsl(0 0% 100%);
    --primary: hsl(12 86% 44%);
    --primary-fg: hsl(0 0% 100%);
    --muted: hsl(30 25% 96%);
    --muted-fg: hsl(25 12% 38%);
    --border: hsl(28 22% 88%);
    --input: hsl(28 22% 52%);
    --warn-bg: hsl(38 100% 96%);
    --warn-border: hsl(38 80% 78%);
    --warn-fg: hsl(32 95% 28%);
    --err-bg: hsl(0 85% 97%);
    --err-border: hsl(0 72% 84%);
    --err-fg: hsl(0 72% 40%);
    --shadow: 0 6px 24px -8px hsl(20 15% 15% / 0.08), 0 2px 6px -2px hsl(20 15% 15% / 0.04);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: hsl(24 14% 7%);
      --fg: hsl(32 28% 92%);
      --card: hsl(24 14% 10%);
      --primary: hsl(14 88% 62%);
      --primary-fg: hsl(0 0% 10%);
      --muted: hsl(24 14% 14%);
      --muted-fg: hsl(32 14% 65%);
      --border: hsl(24 14% 20%);
      --input: hsl(24 14% 44%);
      --warn-bg: hsl(32 40% 14%);
      --warn-border: hsl(34 55% 28%);
      --warn-fg: hsl(38 92% 68%);
      --err-bg: hsl(0 40% 14%);
      --err-border: hsl(0 55% 30%);
      --err-fg: hsl(0 85% 74%);
      --shadow: 0 6px 24px -8px hsl(0 0% 0% / 0.45), 0 2px 6px -2px hsl(0 0% 0% / 0.3);
    }
  }
  * { box-sizing: border-box; }
  body {
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    background: var(--bg);
    color: var(--fg);
    margin: 0;
    min-height: 100vh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 2rem 1rem;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 0.625rem;
    margin-bottom: 1.25rem;
    color: var(--fg);
    font-weight: 700;
    font-size: 1.0625rem;
    letter-spacing: -0.015em;
  }
  .brand-mark { color: hsl(12 86% 44%); display: inline-flex; }
  main {
    width: 100%;
    max-width: 27rem;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 0.75rem;
    padding: 1.5rem;
    box-shadow: var(--shadow);
  }
  h1 { font-size: 1.25rem; line-height: 1.3; margin: 0 0 0.5rem; letter-spacing: -0.015em; }
  p { line-height: 1.55; margin: 0.75rem 0; color: var(--muted-fg); font-size: 0.9375rem; }
  ul { padding-left: 1.25rem; margin: 0.875rem 0; color: var(--muted-fg); font-size: 0.9rem; }
  li { margin: 0.35rem 0; line-height: 1.45; }
  .badge {
    display: inline-block;
    font-size: 0.75rem;
    font-weight: 600;
    background: var(--muted);
    color: var(--muted-fg);
    border: 1px solid var(--border);
    padding: 0.125rem 0.5rem;
    border-radius: 999px;
    margin-left: 0.5rem;
    vertical-align: middle;
  }
  .badge-warn { background: var(--warn-bg); border-color: var(--warn-border); color: var(--warn-fg); }
  .warn {
    background: var(--warn-bg);
    border: 1px solid var(--warn-border);
    color: var(--warn-fg);
    padding: 0.625rem 0.75rem;
    border-radius: 0.5rem;
    font-size: 0.875rem;
  }
  .error {
    background: var(--err-bg);
    border: 1px solid var(--err-border);
    color: var(--err-fg);
    padding: 0.625rem 0.75rem;
    border-radius: 0.5rem;
    font-size: 0.875rem;
  }
  label { display: block; font-size: 0.875rem; font-weight: 600; margin-top: 1.125rem; color: var(--fg); }
  input[type="text"] {
    width: 100%;
    margin-top: 0.375rem;
    padding: 0.625rem 0.75rem;
    background: var(--bg);
    color: var(--fg);
    border: 1px solid var(--input);
    border-radius: 0.5rem;
    font-size: 1rem;
  }
  input[type="text"]:focus { outline: 2px solid var(--primary); outline-offset: 1px; border-color: var(--primary); }
  .actions { display: flex; gap: 0.75rem; margin-top: 1.25rem; }
  button {
    flex: 1;
    padding: 0.65rem 1rem;
    border-radius: 0.5rem;
    font-size: 0.9375rem;
    font-weight: 600;
    cursor: pointer;
    border: 1px solid transparent;
  }
  .allow { background: var(--primary); color: var(--primary-fg); }
  .allow:hover { filter: brightness(0.95); }
  .deny { background: transparent; color: var(--fg); border-color: var(--border); }
  .deny:hover { background: var(--muted); }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.85em;
    background: var(--muted);
    color: var(--fg);
    padding: 0.1rem 0.35rem;
    border-radius: 0.25rem;
  }
</style>
</head>
<body>
  <div class="brand">
    <span class="brand-mark">${VOX_POP_MARK_SVG}</span>
    <span>Vox Pop</span>
  </div>
  <main>
    ${bodyHtml}
  </main>
</body>
</html>`;
}

/** Render the script-free HTML consent page. */
export function renderConsentHtml(view: ConsentPageView): string {
    const clientName = escapeHtml(view.details.clientName || 'An assistant');
    const redirectHost = escapeHtml(view.details.redirectHost || view.details.redirectUri);
    const clientBadge = !view.details.clientDomain
        ? '<span class="badge badge-warn">Unverified client</span>'
        : `<span class="badge">${escapeHtml(view.details.clientDomain)}</span>`;
    const loopbackWarning = view.details.redirectIsLoopback
        ? '<p class="warn">This client redirects to a local application on your computer.</p>'
        : '';
    const errorBlock = view.error
        ? `<p class="error" role="alert">${escapeHtml(view.error)}</p>`
        : '';

    return renderBrandedShell(
        'Connect assistant',
        `<h1>${clientName}${clientBadge}</h1>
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
  </form>`,
    );
}

function renderRefusedHtml(message: string): string {
    return renderBrandedShell(
        'Authorization unavailable',
        `<h1>Cannot connect assistant</h1>
  <p>${escapeHtml(message)}</p>`,
    );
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

/** Shortest `MCP_ATPROTO_SECRET` accepted: 32 characters, as for the system tokens. */
const MCP_ATPROTO_SECRET_MIN_LENGTH = 32;

/**
 * The key that seals MCP sign-in state (in-flight AT Proto OAuth flows, with
 * their DPoP keys) in Postgres. A Worker secret of its own.
 *
 * It used to fall back to `SESSION_JWT_PRIVATE_KEY`. One key doing two jobs
 * meant rotating the session-signing key also invalidated every MCP sign-in in
 * flight, and a leak of either secret's use exposed the other. Now it is this
 * secret or nothing: unset or short, MCP sign-in answers 503 and `/health`
 * says so, rather than borrowing a key meant for something else.
 *
 * Changing it costs little: only sign-ins in progress at that moment are lost.
 * MCP grants that already finished live in `OAUTH_KV` and are not sealed with it.
 */
function mcpAtprotoSecret(): string | null {
    const secret = process.env.MCP_ATPROTO_SECRET?.trim();
    return secret && secret.length >= MCP_ATPROTO_SECRET_MIN_LENGTH ? secret : null;
}

/** For `GET /health`: whether MCP sign-in can run, without the secret itself. */
export function mcpSignInHealth(): { configured: boolean } {
    return { configured: mcpAtprotoSecret() !== null };
}

function getMcpAtprotoAuth(oauth: OAuthHelpers): AtprotoAuth | null {
    const baseSecret = mcpAtprotoSecret();
    if (!baseSecret) {
        logger.error(
            { minLength: MCP_ATPROTO_SECRET_MIN_LENGTH },
            '[mcp-oauth] MCP_ATPROTO_SECRET is unset or too short; MCP sign-in is unavailable',
        );
        return null;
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

/** What a person sees when MCP sign-in is not configured here: a page, not a stack trace. */
function signInUnavailable(): Response {
    return htmlResponse(renderRefusedHtml("Sign-in for AI assistants isn't available right now. Please try again later."), 503);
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
    if (!auth) return signInUnavailable();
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
    if (!auth) return signInUnavailable();
    const res = await auth.handle(c.req.raw);
    return res ?? c.text('Not found', 404);
});

app.get('/client-metadata.json', async (c) => {
    const oauth = await oauthApi(new URL(c.req.url), c.env as Record<string, unknown> | undefined);
    if (!oauth) return c.text('Not found', 404);
    const auth = getMcpAtprotoAuth(oauth);
    if (!auth) return c.text('MCP sign-in is not configured', 503);
    const res = await auth.handle(c.req.raw);
    return res ?? c.text('Not found', 404);
});

export const mcpOAuthRoute = app;
