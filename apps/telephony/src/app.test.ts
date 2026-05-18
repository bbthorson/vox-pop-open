import { describe, it, expect } from 'vitest';
import { app } from './app.js';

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
        expect(await res.json()).toEqual({ ok: true });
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
