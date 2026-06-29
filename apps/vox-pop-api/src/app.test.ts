import { describe, it, expect } from 'vitest';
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

    it('propagates an inbound X-Request-ID', async () => {
        const res = await app().request('/', { headers: { 'X-Request-ID': 'abc-123' } });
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
});
