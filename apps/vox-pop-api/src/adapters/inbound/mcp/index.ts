import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { findUserByDid, getAccountBlock } from '../../../lib/ports/bindings.js';
import { checkRateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { logger } from '../../../lib/logger.js';
import { mcpPropsFromContext, type McpExecutionContext } from './oauth.js';
import { serveMcp } from './serve.js';

/**
 * Read-only MCP endpoint mounted at `/mcp` (plain Hono router, excluded from
 * OpenAPI by construction).
 *
 * Authentication is enforced upstream by `@cloudflare/workers-oauth-provider`
 * (`withMcpOAuth` in `worker.ts`), which verifies the bearer token and hands
 * the sealed grant's `{ did }` on `executionCtx.props`. When `OAUTH_KV` is not
 * bound (local dev without KV, CI) or no grant props are present, this route
 * fails closed with `404`.
 */

function readExecutionCtx(c: Context): McpExecutionContext | undefined {
    try {
        return c.executionCtx as unknown as McpExecutionContext;
    } catch {
        // Hono throws on `c.executionCtx` when running outside Workers (Node / unit tests).
        return undefined;
    }
}

const app = new Hono();

// Dedicated CORS for browser-based MCP clients (Claude web, MCP Inspector)
// without loosening `ALLOWED_ORIGINS` on `/api/v1/*`.
app.use(
    '*',
    cors({
        origin: '*',
        allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
        allowHeaders: ['Content-Type', 'Authorization', 'Mcp-Session-Id', 'MCP-Protocol-Version'],
        exposeHeaders: ['Mcp-Session-Id', 'WWW-Authenticate'],
        maxAge: 600,
    }),
);

app.all('/', async (c) => {
    const props = mcpPropsFromContext(readExecutionCtx(c));
    if (!props) {
        return c.text('Not found', 404);
    }

    const uid = await findUserByDid(props.did);
    if (!uid) {
        return c.json(
            {
                error: 'no_vox_pop_account',
                message: 'No Vox Pop account is linked to this AT Protocol identity.',
            },
            403,
        );
    }

    let block: Awaited<ReturnType<typeof getAccountBlock>> = null;
    try {
        block = await getAccountBlock(uid);
    } catch (err) {
        logger.error(
            { err, requestId: c.get('requestId'), uid },
            '[mcp] account-block check failed',
        );
        return c.json({ error: 'service_unavailable', message: 'Unable to verify account status.' }, 503);
    }
    if (block) {
        return c.json(
            { error: 'account_disabled', message: 'This Vox Pop account is disabled.' },
            403,
        );
    }

    const rate = await checkRateLimit(
        `ratelimit_mcp_${uid}`,
        RATE_LIMITS.read,
        c.get('requestId'),
    );
    if (!rate.allowed) {
        return c.json(
            { error: 'rate_limited', message: 'Too many requests. Please slow down.' },
            429,
        );
    }

    return serveMcp(c.req.raw, { c, viewerUid: uid, did: props.did });
});

export const mcpRoute = app;
