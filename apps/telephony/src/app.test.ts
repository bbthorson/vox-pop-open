import { describe, it, expect, vi } from 'vitest';
import { app, parseAllowedOrigins } from './app.js';

/**
 * Scaffold smoke tests for the telephony service. PR-E2 has no real
 * endpoints — these confirm the Hono app boots, the request-id
 * middleware is wired, and the error handler catches unknown throws.
 * Endpoint-level tests land alongside the real routes in PR-E3/E4.
 */

describe('telephony app scaffold', () => {
    it('GET / returns service identity', async () => {
        const res = await app().request('/');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.service).toBe('vox-pop-telephony');
        expect(body.status).toBe('ok');
        expect(typeof body.requestId).toBe('string');
    });

    it('GET /health returns ok', async () => {
        const res = await app().request('/health');
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            ok: true,
            sha: 'dev',
            deployedAt: null,
        });
    });

    it('GET /health reports the deployed commit the workflow stamped', async () => {
        // The deploy workflow greps this response for GITHUB_SHA; if the sha
        // stops being reported at runtime, every telephony deploy fails.
        vi.stubEnv('COMMIT_SHA', 'deadbeef');
        vi.stubEnv('BUILD_TIME', '2026-08-06T00:00:00Z');
        const res = await app().request('/health');
        expect(await res.json()).toMatchObject({
            sha: 'deadbeef',
            deployedAt: '2026-08-06T00:00:00Z',
        });
        vi.unstubAllEnvs();
    });

    it('stamps and propagates X-Request-ID', async () => {
        const res = await app().request('/health', {
            headers: { 'x-request-id': 'trace-from-upstream' },
        });
        expect(res.headers.get('x-request-id')).toBe('trace-from-upstream');
    });

    it('mints a fresh request id when none inbound', async () => {
        const res = await app().request('/health');
        const id = res.headers.get('x-request-id');
        expect(id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('rejects an inbound X-Request-ID that exceeds 64 chars, mints fresh instead', async () => {
        // Header-bloat / log-bloat defense — 65-char strings shouldn't make it
        // into log lines via the correlation ID.
        const tooLong = 'a'.repeat(65);
        const res = await app().request('/health', {
            headers: { 'x-request-id': tooLong },
        });
        const id = res.headers.get('x-request-id');
        expect(id).not.toBe(tooLong);
        expect(id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('rejects an inbound X-Request-ID with disallowed characters (log-injection defense)', async () => {
        // The Fetch API itself blocks the most dangerous chars (newlines,
        // null bytes) at the Headers layer — so this test exercises chars
        // that ARE valid HTTP header values but shouldn't be in a
        // correlation ID: spaces, semicolons, slashes, equals signs, etc.
        // Anything that could trip up a log sink that doesn't escape JSON
        // properly downstream of pino.
        const malicious = 'attacker; injected=value /path=../etc/passwd';
        const res = await app().request('/health', {
            headers: { 'x-request-id': malicious },
        });
        const id = res.headers.get('x-request-id');
        expect(id).not.toBe(malicious);
        expect(id).not.toContain(' ');
        expect(id).not.toContain(';');
        expect(id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('404s for unknown routes', async () => {
        const res = await app().request('/not-a-real-path');
        expect(res.status).toBe(404);
    });
});

describe('parseAllowedOrigins', () => {
    it('returns localhost default when unset', () => {
        expect(parseAllowedOrigins(undefined)).toEqual(['http://localhost:9002']);
    });

    it('splits on commas and trims whitespace', () => {
        expect(
            parseAllowedOrigins('https://a.example.com, https://b.example.com'),
        ).toEqual(['https://a.example.com', 'https://b.example.com']);
    });

    it('drops empty entries', () => {
        expect(parseAllowedOrigins('https://a.example.com,,  ,https://b.example.com')).toEqual([
            'https://a.example.com',
            'https://b.example.com',
        ]);
    });

    it('falls back to localhost when all entries are empty', () => {
        expect(parseAllowedOrigins(',  ,')).toEqual(['http://localhost:9002']);
    });
});

describe('CORS', () => {
    it('responds to preflight on /users/me/* with allowlisted headers', async () => {
        const originalOrigins = process.env.ALLOWED_ORIGINS;
        process.env.ALLOWED_ORIGINS = 'https://voxpop.example';

        try {
            const res = await app().request('/users/me/call-forwarding', {
                method: 'OPTIONS',
                headers: {
                    origin: 'https://voxpop.example',
                    'access-control-request-method': 'GET',
                    'access-control-request-headers': 'authorization',
                },
            });

            expect(res.status).toBe(204);
            expect(res.headers.get('access-control-allow-origin')).toBe(
                'https://voxpop.example',
            );
            expect(res.headers.get('access-control-allow-credentials')).toBe('true');
            expect(res.headers.get('access-control-allow-methods')).toContain('GET');
            expect(res.headers.get('access-control-allow-methods')).toContain('POST');
        } finally {
            if (originalOrigins === undefined) {
                delete process.env.ALLOWED_ORIGINS;
            } else {
                process.env.ALLOWED_ORIGINS = originalOrigins;
            }
        }
    });

    it('does NOT attach CORS headers to SIP webhook routes (server-to-server)', async () => {
        // Twilio is a server-side caller — adding CORS would only add
        // latency from preflight. Confirm no allow-origin echo on a
        // preflight against the webhook path.
        const res = await app().request('/webhooks/sip', {
            method: 'OPTIONS',
            headers: {
                origin: 'https://voxpop.example',
                'access-control-request-method': 'POST',
            },
        });

        expect(res.headers.get('access-control-allow-origin')).toBeNull();
    });
});
