import type {
    OAuthHelpers,
    OAuthProviderOptions,
    OAuthResourceAuth,
} from '@cloudflare/workers-oauth-provider';

/**
 * OAuth 2.1 Authorization Server wrapper for the Vox Pop MCP endpoint (`/mcp`).
 *
 * Mirrors the two-layer pattern proven in `bbthorson/cotidal`
 * (`src/lib/mcp/member-auth.ts`):
 *
 *   1. `@cloudflare/workers-oauth-provider` owns the OAuth protocol: discovery
 *      documents (`/.well-known/oauth-protected-resource/mcp`,
 *      `/.well-known/oauth-authorization-server`), dynamic client registration
 *      (`/oauth/register`), token issuance (`/oauth/token`), and bearer token
 *      verification on `/mcp`. Clients, grants, and tokens are stored hashed
 *      and sealed in the `OAUTH_KV` namespace.
 *   2. `@bbthorson/atproto-cf-auth` (in `authorize.ts`) is used *only* on
 *      `/oauth/authorize` → `/oauth/callback` in identity mode to prove the
 *      creator's AT Protocol DID. The assistant never holds an AT-Proto token,
 *      and no AT-Proto PDS session is retained.
 *
 * **Lazy runtime import:** `@cloudflare/workers-oauth-provider` imports
 * `cloudflare:workers`, which exists on `workerd` and not in Node.js (used by
 * `src/index.ts`, `scripts/emit-openapi.ts`, and Vitest). We therefore import
 * only types at module scope and dynamically `import()` the library only when
 * `OAUTH_KV` is actually bound. When `OAUTH_KV` is absent, this wrapper is a
 * pure no-op pass-through and `/mcp` returns `404`.
 */

export const MCP_PATH = '/mcp';
export const OAUTH_AUTHORIZE_PATH = '/oauth/authorize';
export const OAUTH_TOKEN_PATH = '/oauth/token';
export const OAUTH_REGISTER_PATH = '/oauth/register';
export const OAUTH_KV_BINDING = 'OAUTH_KV';

/** V1 is strictly read-only. */
export const MCP_SCOPES = { read: 'voxpop:read' } as const;

/** Sealed grant payload injected by `workers-oauth-provider` as `ctx.props`. */
export interface McpGrantProps {
    did: string;
}

/**
 * Key a grant by the creator's DID. `workers-oauth-provider` rejects `:` in
 * `userId`, which every DID contains; percent-encoding is reversible and
 * collision-free. The DID acted on is always `props.did`, never this key.
 */
export function grantUserId(did: string): string {
    return encodeURIComponent(did);
}

export function didFromGrantUserId(userId: string): string {
    return decodeURIComponent(userId);
}

/** Read the verified DID from the execution context injected by `OAuthProvider`. */
export function mcpPropsFromContext(
    ctx: { props?: unknown; auth?: OAuthResourceAuth } | undefined,
): McpGrantProps | null {
    const did = (ctx?.props as Partial<McpGrantProps> | undefined)?.did;
    return typeof did === 'string' && did.startsWith('did:') ? { did } : null;
}

export interface McpExecutionContext {
    waitUntil(promise: Promise<unknown>): void;
    passThroughOnException(): void;
    props?: unknown;
    auth?: OAuthResourceAuth;
}

export interface WorkerFetchHandler<Env = Record<string, unknown>> {
    fetch(request: Request, env: Env, ctx: McpExecutionContext): Response | Promise<Response>;
}

type EnvRecord = Record<string, unknown>;

/**
 * Origins the OAuth provider may name as an issuer: HTTPS, or plain HTTP on
 * loopback for `wrangler dev`. Any other scheme would throw at construction.
 */
export function issuerOrigin(url: URL): string | null {
    if (url.protocol === 'https:') return url.origin;
    const loopback =
        url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
    return url.protocol === 'http:' && loopback ? url.origin : null;
}

function providerOptions<E extends EnvRecord>(
    origin: string,
    handler: WorkerFetchHandler<E>,
): OAuthProviderOptions<E> {
    return {
        apiRoute: MCP_PATH,
        apiHandler: handler as never,
        defaultHandler: handler as never,
        authorizeEndpoint: OAUTH_AUTHORIZE_PATH,
        tokenEndpoint: OAUTH_TOKEN_PATH,
        clientRegistrationEndpoint: OAUTH_REGISTER_PATH,
        scopesSupported: [MCP_SCOPES.read],
        requiredScopes: [MCP_SCOPES.read],
        resourceMetadata: {
            resource: `${origin}${MCP_PATH}`,
            authorization_servers: [origin],
            resource_name: 'Vox Pop',
        },
    };
}

const NO_HANDLER: WorkerFetchHandler<EnvRecord> = {
    fetch: () => new Response(null, { status: 404 }),
};

/**
 * Resolve `OAuthHelpers` for `/oauth/authorize` and `/oauth/callback`.
 * Returns `null` when `OAUTH_KV` is unbound or the request origin cannot be an
 * issuer.
 */
export async function oauthApi(
    requestUrl: URL,
    env: EnvRecord | undefined,
): Promise<OAuthHelpers | null> {
    const origin = issuerOrigin(requestUrl);
    if (!env?.[OAUTH_KV_BINDING] || !origin) return null;
    const { getOAuthApi } = await import('@cloudflare/workers-oauth-provider');
    return getOAuthApi(providerOptions(origin, NO_HANDLER), env);
}

/**
 * Wrap the Worker's `fetch` handler with per-origin `OAuthProvider` instances
 * (so tokens issued on one origin cannot replay on another, while supporting
 * `api.voxpop.audio`, `*.workers.dev`, and loopback `wrangler dev`).
 */
export function withMcpOAuth<E extends EnvRecord>(
    handler: WorkerFetchHandler<E>,
): WorkerFetchHandler<E> {
    const providers = new Map<string, Promise<WorkerFetchHandler<E>>>();

    function providerFor(origin: string): Promise<WorkerFetchHandler<E>> {
        let provider = providers.get(origin);
        if (!provider) {
            provider = import('@cloudflare/workers-oauth-provider').then(
                ({ OAuthProvider }) =>
                    new OAuthProvider<E>(
                        providerOptions(origin, handler),
                    ) as unknown as WorkerFetchHandler<E>,
            );
            providers.set(origin, provider);
        }
        return provider;
    }

    return {
        async fetch(request, env, ctx) {
            const origin = issuerOrigin(new URL(request.url));
            if (!env?.[OAUTH_KV_BINDING] || !origin) {
                return handler.fetch(request, env, ctx);
            }
            const provider = await providerFor(origin);
            return provider.fetch(request, env, ctx);
        },
    };
}
