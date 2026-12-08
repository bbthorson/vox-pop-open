import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

const findUserByDid = vi.fn();
const getAccountBlock = vi.fn();
const checkRateLimit = vi.fn();

vi.mock('../../../lib/ports/bindings.js', () => ({
    findUserByDid: (...args: unknown[]) => findUserByDid(...args),
    getAccountBlock: (...args: unknown[]) => getAccountBlock(...args),
    readOAuthState: vi.fn(),
    writeOAuthState: vi.fn(),
    deleteOAuthState: vi.fn(),
}));

vi.mock('../../../middleware/rate-limit.js', async () => {
    const actual = await vi.importActual<typeof import('../../../middleware/rate-limit.js')>(
        '../../../middleware/rate-limit.js',
    );
    return {
        ...actual,
        checkRateLimit: (...args: unknown[]) => checkRateLimit(...args),
    };
});

import {
    MCP_SCOPES,
    didFromGrantUserId,
    grantUserId,
    issuerOrigin,
    mcpPropsFromContext,
    withMcpOAuth,
} from './oauth.js';
import {
    decideMcpConsent,
    finishMcpSignIn,
    renderConsentHtml,
    showMcpConsent,
} from './authorize.js';
import { mcpRoute } from './index.js';

function makeMockOAuth(): OAuthHelpers {
    return {
        parseAuthRequest: vi.fn().mockResolvedValue({
            clientId: 'client-1',
            redirectUri: 'http://127.0.0.1:4321/cb',
            scope: [MCP_SCOPES.read],
            state: 'xyz',
        }),
        describeConsent: vi.fn().mockResolvedValue({
            clientId: 'client-1',
            clientName: 'Claude Desktop',
            redirectUri: 'http://127.0.0.1:4321/cb',
            redirectHost: '127.0.0.1:4321',
            redirectIsLoopback: true,
            scope: [MCP_SCOPES.read],
        }),
        beginConsent: vi.fn().mockResolvedValue({
            handle: 'consent-handle-1',
            headers: new Headers({ 'Set-Cookie': '__Host-consent=abc; HttpOnly; Secure' }),
        }),
        denyConsent: vi.fn().mockResolvedValue({
            headers: new Headers({ Location: 'http://127.0.0.1:4321/cb?error=access_denied' }),
        }),
        approveConsent: vi.fn().mockResolvedValue({
            request: {
                clientId: 'client-1',
                redirectUri: 'http://127.0.0.1:4321/cb',
                scope: [MCP_SCOPES.read],
                state: 'xyz',
            },
            headers: new Headers(),
        }),
        beginUpstream: vi.fn().mockResolvedValue({
            state: 'upstream-state-1',
            headers: new Headers({ 'Set-Cookie': '__Host-up=1; HttpOnly; Secure' }),
        }),
        finishUpstream: vi.fn().mockResolvedValue({
            request: {
                clientId: 'client-1',
                redirectUri: 'http://127.0.0.1:4321/cb',
                scope: [MCP_SCOPES.read],
                state: 'xyz',
            },
            data: { startedAt: Date.now() },
            headers: new Headers(),
        }),
        completeAuthorization: vi.fn().mockResolvedValue({
            redirectTo: 'http://127.0.0.1:4321/cb?code=authcode123&state=xyz',
        }),
    } as unknown as OAuthHelpers;
}

describe('MCP OAuth helpers & consent flow', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        getAccountBlock.mockResolvedValue(null);
        checkRateLimit.mockResolvedValue({ allowed: true });
    });

    it('round-trips DIDs through grantUserId without colons', () => {
        for (const did of ['did:plc:abc123xyz', 'did:web:example.com']) {
            const encoded = grantUserId(did);
            expect(encoded).not.toContain(':');
            expect(didFromGrantUserId(encoded)).toBe(did);
        }
    });

    it('accepts https and loopback http origins as OAuth issuers', () => {
        expect(issuerOrigin(new URL('https://api.voxpop.audio/mcp'))).toBe('https://api.voxpop.audio');
        expect(issuerOrigin(new URL('http://127.0.0.1:8787/mcp'))).toBe('http://127.0.0.1:8787');
        expect(issuerOrigin(new URL('http://example.com/mcp'))).toBeNull();
    });

    it('passes through directly when OAUTH_KV is unbound', async () => {
        const inner = vi.fn().mockResolvedValue(new Response('ok'));
        const wrapped = withMcpOAuth({ fetch: inner });
        const req = new Request('https://api.voxpop.audio/health');
        const res = await wrapped.fetch(req, {}, { waitUntil() {}, passThroughOnException() {} });
        expect(inner).toHaveBeenCalledOnce();
        expect(await res.text()).toBe('ok');
    });

    it('extracts valid DID props and ignores invalid shapes', () => {
        expect(mcpPropsFromContext({ props: { did: 'did:plc:abc' } })).toEqual({ did: 'did:plc:abc' });
        expect(mcpPropsFromContext({ props: { did: 'not-a-did' } })).toBeNull();
        expect(mcpPropsFromContext(undefined)).toBeNull();
    });

    it('renders unverified client badge and loopback warning on consent page', async () => {
        const oauth = makeMockOAuth();
        const view = await showMcpConsent(
            new Request('https://api.voxpop.audio/oauth/authorize?client_id=client-1'),
            oauth,
        );
        expect(!(view instanceof Response) && view.kind === 'consent').toBe(true);
        if (!(view instanceof Response) && view.kind === 'consent') {
            const html = renderConsentHtml(view);
            expect(html).toContain('Claude Desktop');
            expect(html).toContain('Unverified client');
            expect(html).toContain('local application');
            expect(html).toContain('phone numbers and emails are never shared');
        }
    });

    it('redirects with access_denied when user clicks Deny', async () => {
        const oauth = makeMockOAuth();
        const form = new FormData();
        form.set('consent', 'consent-handle-1');
        form.set('decision', 'deny');
        const res = await decideMcpConsent(
            new Request('https://api.voxpop.audio/oauth/authorize', { method: 'POST', body: form }),
            oauth,
            { authorize: vi.fn() },
        );
        expect(res).toBeInstanceOf(Response);
        expect((res as Response).status).toBe(302);
        expect((res as Response).headers.get('Location')).toContain('access_denied');
    });

    it('refuses unknown DID on finishMcpSignIn without creating an account', async () => {
        const oauth = makeMockOAuth();
        findUserByDid.mockResolvedValueOnce(null);

        const res = await finishMcpSignIn(
            {
                user: { did: 'did:plc:stranger', handle: 'stranger.bsky.social', signedInAt: new Date().toISOString() },
                request: new Request('https://api.voxpop.audio/oauth/callback?code=123'),
                flow: { context: { upstreamState: 'upstream-state-1' }, callbackPath: '/callback' },
            },
            oauth,
        );

        expect(res.status).toBe(403);
        expect(await res.text()).toContain('No Vox Pop account');
        expect(res.headers.get('Content-Security-Policy')).not.toContain('form-action');
        expect(oauth.completeAuthorization).not.toHaveBeenCalled();
    });

    it('completes OAuth grant with sealed DID props for an active creator', async () => {
        const oauth = makeMockOAuth();
        findUserByDid.mockResolvedValueOnce('creator-1');

        const res = await finishMcpSignIn(
            {
                user: { did: 'did:plc:creator1', handle: 'creator.bsky.social', signedInAt: new Date().toISOString() },
                request: new Request('https://api.voxpop.audio/oauth/callback?code=123'),
                flow: { context: { upstreamState: 'upstream-state-1' }, callbackPath: '/callback' },
            },
            oauth,
        );

        expect(res.status).toBe(302);
        expect(res.headers.get('Location')).toContain('code=authcode123');
        expect(oauth.completeAuthorization).toHaveBeenCalledWith(
            expect.objectContaining({
                userId: grantUserId('did:plc:creator1'),
                props: { did: 'did:plc:creator1' },
                scope: [MCP_SCOPES.read],
            }),
        );
    });

    describe('/mcp route authz', () => {
        const makeExecCtx = (did: string): Parameters<typeof mcpRoute.fetch>[2] => ({
            waitUntil() {},
            passThroughOnException() {},
            props: { did },
        });

        it('returns 404 when no grant props are present (fail-closed)', async () => {
            const res = await mcpRoute.fetch(new Request('https://api.voxpop.audio/', { method: 'POST' }));
            expect(res.status).toBe(404);
        });

        it('returns 403 when authenticated DID has no Vox Pop account', async () => {
            findUserByDid.mockResolvedValueOnce(null);
            const res = await mcpRoute.fetch(
                new Request('https://api.voxpop.audio/', { method: 'POST' }),
                {},
                makeExecCtx('did:plc:unknown'),
            );
            expect(res.status).toBe(403);
        });

        it('returns 403 when creator account is disabled', async () => {
            findUserByDid.mockResolvedValueOnce('creator-disabled');
            getAccountBlock.mockResolvedValueOnce({ reason: 'disabled' });
            const res = await mcpRoute.fetch(
                new Request('https://api.voxpop.audio/', { method: 'POST' }),
                {},
                makeExecCtx('did:plc:disabled'),
            );
            expect(res.status).toBe(403);
        });

        it('returns 429 when rate limited', async () => {
            findUserByDid.mockResolvedValueOnce('creator-1');
            checkRateLimit.mockResolvedValueOnce({ allowed: false });
            const res = await mcpRoute.fetch(
                new Request('https://api.voxpop.audio/', { method: 'POST' }),
                {},
                makeExecCtx('did:plc:creator1'),
            );
            expect(res.status).toBe(429);
        });
    });
});
