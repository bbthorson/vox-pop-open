import { vi } from 'vitest';
import type { SessionAudience } from '@vox-pop/shared';
import { testSessionToken } from './session.js';
import { SYSTEM_CALLERS } from '../middleware/system-auth.js';

/**
 * Request helpers for the BFF route tests in `adapters/inbound/rest/`.
 *
 * Each returns plain `headers` or a `RequestInit`, to pass to
 * `app().request(path, init)`. They name the caller a request is made as, so a
 * reader doesn't have to find a `beforeEach` to learn who is signed in:
 *
 * ```typescript
 * await app().request('/api/v1/users/me', { headers: asUser('u-1') });
 * await app().request('/api/v1/replies', jsonRequest('POST', body, asUser('u-1')));
 * await app().request('/api/v1/system/users', jsonRequest('POST', body, systemAuth()));
 * ```
 *
 * `asUser` needs the session-verifier mock from `session.ts`. `systemAuth`
 * needs nothing mocked: it stubs every caller's secret and sends the matching
 * bearer, so the real `requireSystemAuth` runs.
 */

/** Headers for a request signed in as `uid`. Needs `sessionVerifierModule()`. */
export function asUser(uid: string, audience: SessionAudience = 'creator'): Record<string, string> {
    return { authorization: `Bearer ${testSessionToken(uid, audience)}` };
}

/** Headers for a request signed in as a phone-OTP responder. */
export function asResponder(uid: string): Record<string, string> {
    return asUser(uid, 'responder');
}

/**
 * The system secret these tests present, 32 characters to satisfy the length
 * floor `requireSystemAuth` enforces.
 */
export const TEST_SYSTEM_TOKEN = 'test-system-token-1234567890abcd';

/**
 * Headers for a `/api/v1/system/*` call. Stubs **every** caller's secret
 * (`SYSTEM_CALLERS`) to the same value as a side effect, so the token passes
 * whichever callers a route allows: these are route tests, and which caller may
 * reach which route is `middleware/system-auth.test.ts`'s job. Call it inside a
 * test or a `beforeEach`: the presets undo every `vi.stubEnv` before each test,
 * so a module-scope call is gone by the first.
 */
export function systemAuth(token: string = TEST_SYSTEM_TOKEN): Record<string, string> {
    for (const envVar of Object.values(SYSTEM_CALLERS)) vi.stubEnv(envVar, token);
    return { authorization: `Bearer ${token}` };
}

/** Unset every caller's secret: the BFF's fail-closed state. */
export function withoutSystemSecrets(): void {
    for (const envVar of Object.values(SYSTEM_CALLERS)) vi.stubEnv(envVar, undefined);
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * A `RequestInit` with a JSON body. `body` is omitted from the request when it
 * is `undefined`, so a bodiless `DELETE` reads the same as the rest.
 */
export function jsonRequest(method: Method, body: unknown, headers: Record<string, string> = {}): RequestInit {
    if (body === undefined) return { method, headers };
    return {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
    };
}
