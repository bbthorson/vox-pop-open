import { Hono } from 'hono';
import {
    consumeGroupOAuthStartToken,
    getGroupOAuthClient,
} from '../../../lib/atmosphere-groups/oauth.js';
import { runAfterResponse } from '../../../lib/after-response.js';
import { logger } from '../../../lib/logger.js';

/**
 * `/api/v1/group-oauth` — AT Protocol OAuth client endpoints for Atmosphere Groups.
 *
 * Mounted on `apps/vox-pop-api` (analogous to `/oauth` for MCP):
 *   - `GET /client-metadata.json` — OAuth client metadata (`client_id`)
 *   - `GET /jwks.json`            — public signing JWKS (when confidential)
 *   - `GET /start?t=<token>`      — consumes a one-time start token issued by
 *                                   `POST /api/v1/organizations/:orgId/group/oauth/start`,
 *                                   sets the first-party browser nonce cookie,
 *                                   and 302-redirects to the group host
 *   - `GET /callback`             — OAuth callback from the group host
 */

const app = new Hono();

function webBaseUrl(): string {
    return (process.env.APP_BASE_URL || 'https://inbox.voxpop.audio').replace(/\/+$/, '');
}

function redirectToSettingsError(orgSlug: string | undefined, code: string): Response {
    const path = orgSlug ? `/orgs/${encodeURIComponent(orgSlug)}/settings` : '/';
    const url = new URL(path, webBaseUrl());
    url.searchParams.set('group_error', code);
    return new Response(null, {
        status: 302,
        headers: {
            Location: url.toString(),
            'Cache-Control': 'no-store',
        },
    });
}

app.get('/client-metadata.json', async (c) => {
    const auth = getGroupOAuthClient({ origin: new URL(c.req.url).origin });
    if (!auth) return c.text('Atmosphere Group OAuth is not configured', 503);
    const res = await auth.handle(c.req.raw);
    return res ?? c.text('Not found', 404);
});

app.get('/jwks.json', async (c) => {
    const auth = getGroupOAuthClient({ origin: new URL(c.req.url).origin });
    if (!auth) return c.text('Atmosphere Group OAuth is not configured', 503);
    const res = await auth.handle(c.req.raw);
    return res ?? c.text('Not found', 404);
});

app.get('/start', async (c) => {
    const token = c.req.query('t') ?? '';
    const payload = await consumeGroupOAuthStartToken(token);
    if (!payload) {
        return redirectToSettingsError(undefined, 'expired_start_token');
    }

    const auth = getGroupOAuthClient({ origin: new URL(c.req.url).origin });
    if (!auth) {
        return redirectToSettingsError(payload.context.orgSlug, 'oauth_not_configured');
    }

    const input =
        payload.target.kind === 'server'
            ? {
                  server: payload.target.server,
                  ...(payload.prompt ? { prompt: payload.prompt } : {}),
                  context: payload.context,
              }
            : {
                  handle: payload.target.handle,
                  ...(payload.prompt ? { prompt: payload.prompt } : {}),
                  context: payload.context,
              };

    const result = await auth.authorize(c.req.raw, input);
    if (!result.ok) {
        logger.warn(
            { err: result.cause, error: result.error, orgId: payload.context.orgId },
            '[group-oauth] authorize failed',
        );
        return redirectToSettingsError(payload.context.orgSlug, result.error);
    }

    const headers = new Headers({
        Location: result.url,
        'Cache-Control': 'no-store',
    });
    for (const cookie of result.cookies) {
        headers.append('Set-Cookie', cookie);
    }
    return new Response(null, { status: 302, headers });
});

app.get('/callback', async (c) => {
    const auth = getGroupOAuthClient({
        origin: new URL(c.req.url).origin,
        runAfterResponse: (work) => runAfterResponse(c, work),
    });
    if (!auth) return redirectToSettingsError(undefined, 'oauth_not_configured');
    const res = await auth.handle(c.req.raw);
    return res ?? c.text('Not found', 404);
});

export { app as groupOAuthRoute };
