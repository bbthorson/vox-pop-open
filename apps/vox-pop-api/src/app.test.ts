import { describe, it, expect, vi } from 'vitest';
import { app, parseAllowedOrigins } from './app.js';

/**
 * A1 scaffold smoke test — the BFF boots, health endpoints respond, and the
 * CORS allowlist parser behaves. Route-family tests arrive with the routes in
 * A3.
 */
describe('@vox-pop/api scaffold', () => {
    it('serves service info at /', async () => {
        const res = await app().request('/');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toMatchObject({ service: 'vox-pop-api', status: 'ok' });
        expect(res.headers.get('X-Request-ID')).toBeTruthy();
    });

    it('serves /health', async () => {
        const res = await app().request('/health');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.ok).toBe(true);
    });

    it('reports the app-DID key state on /health, without the private half', async () => {
        // This is how a deploy is checked against the published DID document:
        // curl /health, compare publicJwk.x to the point decoded out of
        // did.json's publicKeyMultibase. Unconfigured here, which is the shape
        // every environment reports before the secret is provisioned.
        const body = await (await app().request('/health')).json();
        expect(body.appDidKey).toEqual({ configured: false, valid: false });
        expect(JSON.stringify(body)).not.toContain('"d"');
    });

    it('reports whether the PII keys load on /health, without key material', async () => {
        const body = await (await app().request('/health')).json();
        // Tests run on the committed dev keys.
        expect(body.piiKeys).toEqual({ ok: true, currentKeyId: 'dev' });
    });

    it('reports whether Twilio Verify is configured on /health, without credentials', async () => {
        const body = await (await app().request('/health')).json();
        expect(body.twilioVerify).toEqual({ configured: false });
    });

    it('reports whether MCP sign-in is configured on /health, without the secret', async () => {
        vi.stubEnv('MCP_ATPROTO_SECRET', undefined);
        expect((await (await app().request('/health')).json()).mcpSignIn).toEqual({ configured: false });

        // Too short to seal with: as good as unset.
        vi.stubEnv('MCP_ATPROTO_SECRET', 'short');
        expect((await (await app().request('/health')).json()).mcpSignIn).toEqual({ configured: false });

        const secret = 'm'.repeat(32);
        vi.stubEnv('MCP_ATPROTO_SECRET', secret);
        const res = await app().request('/health');
        const text = await res.text();
        expect(JSON.parse(text).mcpSignIn).toEqual({ configured: true });
        expect(text).not.toContain(secret);
    });

    it('propagates an inbound X-Request-ID', async () => {
        const res = await app().request('/', { headers: { 'X-Request-ID': 'abc-123' } });
        expect(res.headers.get('X-Request-ID')).toBe('abc-123');
    });

    it('mints a fresh request id when none inbound', async () => {
        const res = await app().request('/');
        expect(res.headers.get('X-Request-ID')).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('rejects an inbound X-Request-ID over 64 chars, minting a fresh one', async () => {
        // Log-bloat defense: the ID is stamped on every log line for the
        // request, so an oversized value multiplies across the whole trace.
        const tooLong = 'a'.repeat(65);
        const res = await app().request('/', { headers: { 'X-Request-ID': tooLong } });
        const id = res.headers.get('X-Request-ID');
        expect(id).not.toBe(tooLong);
        expect(id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('rejects an inbound X-Request-ID with disallowed characters (log-injection defense)', async () => {
        // The Headers layer already blocks newlines and null bytes, so this
        // exercises characters that are legal in an HTTP header value but have
        // no business in a correlation ID: spaces, semicolons, slashes, equals.
        const malicious = 'attacker; injected=value /path=../etc/passwd';
        const res = await app().request('/', { headers: { 'X-Request-ID': malicious } });
        const id = res.headers.get('X-Request-ID');
        expect(id).not.toBe(malicious);
        expect(id).not.toContain(' ');
        expect(id).not.toContain(';');
        expect(id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('trims surrounding whitespace off an otherwise valid inbound ID', async () => {
        const res = await app().request('/', { headers: { 'X-Request-ID': '  abc-123  ' } });
        expect(res.headers.get('X-Request-ID')).toBe('abc-123');
    });

    describe('parseAllowedOrigins', () => {
        it('falls back to localhost when unset', () => {
            expect(parseAllowedOrigins(undefined)).toEqual(['http://localhost:9002']);
        });

        it('splits + trims a comma list', () => {
            expect(parseAllowedOrigins('https://a.com, https://b.com')).toEqual([
                'https://a.com',
                'https://b.com',
            ]);
        });

        it('falls back when the list is empty/whitespace', () => {
            expect(parseAllowedOrigins('  ,  ')).toEqual(['http://localhost:9002']);
        });
    });

    describe('API reference', () => {
        it('serves the rendered reference at /docs', async () => {
            const res = await app().request('/docs');
            expect(res.status).toBe(200);
            expect(res.headers.get('content-type')).toContain('text/html');
            const html = await res.text();
            // It must point at the SAME document the service emits — the whole
            // point is one spec rendered, not a second copy to keep in sync.
            expect(html).toContain('data-url="/openapi.json"');
            // Pinned, not @latest: a Scalar release must not change this page
            // without a deploy.
            expect(html).toMatch(/@scalar\/api-reference@\d+\.\d+\.\d+/);
        });

        it('does not shadow the API surface', async () => {
            // `/docs` is registered before the routes; make sure that didn't
            // swallow anything under /api/v1.
            const res = await app().request('/api/v1/users/me');
            expect(res.status).toBe(401);
        });
    });

    /**
     * Mount-order regression guard.
     *
     * Three routers mount at `/api/v1/users`, and one of them (`usersPublicRoute`)
     * carries `/{handle}`. It is mounted LAST on purpose so the literal paths —
     * `/me`, `/switch-org` — match first. `app.ts` documents that in a comment,
     * which does not fail when someone reorders the `.route()` calls.
     *
     * These assertions do. Each probe hits a literal path whose correct route is
     * auth-guarded, while the parameterized route that would shadow it is fully
     * public (`security: []`). So an UNAUTHENTICATED request is the discriminator,
     * with no mocking and no I/O:
     *
     *   401 → the literal, auth-guarded route matched. Correct.
     *   404 → `/{handle}` matched instead and found no user by that name. Shadowed.
     *
     * The sibling pin in `openapi-contract.test.ts` stops the ambiguous-pair SET
     * from growing; this stops the existing pairs from resolving the wrong way.
     */
    describe('route mount order (ambiguous literal-vs-param paths)', () => {
        it('GET /api/v1/users/me hits the profile route, not /users/{handle}', async () => {
            const res = await app().request('/api/v1/users/me');
            expect(res.status).toBe(401);
        });

        it('POST /api/v1/users/switch-org hits the action route, not /users/{handle}', async () => {
            const res = await app().request('/api/v1/users/switch-org', { method: 'POST' });
            expect(res.status).toBe(401);
        });

        it('GET /api/v1/users/me/channels is not shadowed either', async () => {
            const res = await app().request('/api/v1/users/me/channels');
            expect(res.status).toBe(401);
        });
    });
});
