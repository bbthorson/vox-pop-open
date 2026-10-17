import { describe, it, expect } from 'vitest';
import { z } from '@hono/zod-openapi';
import { createAppRoute } from './openapi-route.js';
import { optionalAuth, requireAuth } from '../middleware/auth.js';

/**
 * The module-load failures `createAppRoute` raises when a route's declaration
 * contradicts its auth middleware. The happy paths are covered against the
 * real document in `openapi-contract.test.ts`; these are the cases no real
 * route exercises, because each one fails the build.
 */
const base = {
    method: 'get' as const,
    path: '/x',
    operationId: 'probe',
    responses: { 200: { description: 'ok', content: { 'application/json': { schema: z.object({}) } } } },
};

const audiencesOf = (route: unknown) => (route as Record<string, unknown>)['x-voxpop-audiences'];
const securityOf = (route: unknown) => (route as Record<string, unknown>).security;

describe('createAppRoute access derivation', () => {
    it('emits the requireAuth audiences and a bearer requirement', () => {
        const route = createAppRoute({ ...base, middleware: [requireAuth({ audiences: ['creator', 'api'] })] as const });
        expect(audiencesOf(route)).toEqual(['creator', 'api']);
        expect(securityOf(route)).toEqual([{ bearerAuth: [] }]);
    });

    it('emits the optionalAuth audiences and an optional bearer', () => {
        const route = createAppRoute({ ...base, middleware: [optionalAuth({ audiences: ['creator', 'api'] })] as const });
        expect(audiencesOf(route)).toEqual(['creator', 'api']);
        expect(securityOf(route)).toEqual([{}, { bearerAuth: [] }]);
    });

    it('marks a declared-anonymous route anonymous', () => {
        const route = createAppRoute({ ...base, security: [] });
        expect(audiencesOf(route)).toEqual(['anonymous']);
        expect(securityOf(route)).toEqual([]);
    });

    it('throws for a route with no auth middleware and no security: []', () => {
        expect(() => createAppRoute({ ...base })).toThrow(/no requireAuth\(\)\/optionalAuth\(\)/);
    });

    it('throws when an authenticated route hand-writes security', () => {
        expect(() =>
            createAppRoute({ ...base, middleware: [requireAuth()] as const, security: [] }),
        ).toThrow(/security is derived/);
    });

    it('throws when a requireAuth() route sets x-voxpop-public', () => {
        expect(() =>
            createAppRoute({ ...base, middleware: [requireAuth()] as const, 'x-voxpop-public': true }),
        ).toThrow(/only for routes that admit anonymous callers/);
    });

    // The flag is documentation: an optionalAuth() route keeps its audiences
    // and its optional bearer, so runtime access is exactly what it was.
    it('lets an optionalAuth() route set x-voxpop-public without changing its access', () => {
        const route = createAppRoute({ ...base, middleware: [optionalAuth()] as const, 'x-voxpop-public': true });
        expect(audiencesOf(route)).toEqual(['creator']);
        expect(securityOf(route)).toEqual([{}, { bearerAuth: [] }]);
    });

    it('throws when x-voxpop-public is anything but true', () => {
        expect(() =>
            createAppRoute({ ...base, middleware: [optionalAuth()] as const, 'x-voxpop-public': false }),
        ).toThrow(/must be `true` or absent/);
    });

    it('throws when a route hand-writes x-voxpop-audiences', () => {
        expect(() =>
            createAppRoute({ ...base, security: [], 'x-voxpop-audiences': ['api'] }),
        ).toThrow(/derived from the auth middleware/);
    });
});
