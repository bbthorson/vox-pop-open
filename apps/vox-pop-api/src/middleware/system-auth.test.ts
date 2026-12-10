import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { requireSystemAuth, type SystemCaller } from './system-auth.js';
import { requestId } from './request-id.js';

/**
 * Tests for the system-auth middleware. Built fresh per test because the
 * middleware reads the caller secrets from `process.env` at request time —
 * each test sets/clears the env to keep cases isolated. The single-secret
 * cases below use the `web` caller's secret; any caller's would do.
 */

// Must be ≥ SYSTEM_AUTH_TOKEN_MIN_LENGTH (32) or the too-short fail-closed
// guard fires before any comparison runs.
const VALID_SECRET = 'test-secret-abcdefghijklmnopqrstuvwxyz';

function makeApp(callers: readonly SystemCaller[] = ['web', 'public', 'telephony', 'ops']) {
    const app = new Hono();
    app.use('*', requestId());
    app.get('/protected', requireSystemAuth({ callers }), (c) =>
        c.json({ ok: true, callers: c.get('systemCallers') }),
    );
    return app;
}

describe('requireSystemAuth', () => {
    beforeEach(() => {
        vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', VALID_SECRET);
    });

    it("returns 200 when the bearer matches a caller's secret", async () => {
        const res = await makeApp().request('/protected', {
            headers: { authorization: `Bearer ${VALID_SECRET}` },
        });
        expect(res.status).toBe(200);
    });

    it('returns 401 when no authorization header', async () => {
        const res = await makeApp().request('/protected');
        expect(res.status).toBe(401);
        const body = await res.json();
        expect(body.error.message).toMatch(/System authentication required/);
    });

    it('returns 401 when bearer token does not match', async () => {
        const res = await makeApp().request('/protected', {
            headers: { authorization: 'Bearer wrong-secret-but-still-long-enough-32' },
        });
        expect(res.status).toBe(401);
        const body = await res.json();
        expect(body.error.message).toMatch(/Invalid system credentials/);
    });

    it('returns 401 when authorization header is malformed (no Bearer prefix)', async () => {
        const res = await makeApp().request('/protected', {
            headers: { authorization: VALID_SECRET },
        });
        expect(res.status).toBe(401);
    });

    it('returns 503 (fail-closed) when no caller secret is set', async () => {
        vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', undefined);
        const res = await makeApp().request('/protected', {
            headers: { authorization: 'Bearer anything' },
        });
        expect(res.status).toBe(503);
    });

    it('returns 503 when the secret is an empty string', async () => {
        vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', '');
        const res = await makeApp().request('/protected', {
            headers: { authorization: 'Bearer anything' },
        });
        expect(res.status).toBe(503);
    });

    it('returns 503 when the secret is only whitespace', async () => {
        // Trimmed to empty ⇒ same fail-closed path as an unset var.
        vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', '   \n');
        const res = await makeApp().request('/protected', {
            headers: { authorization: 'Bearer anything' },
        });
        expect(res.status).toBe(503);
    });

    it('returns 503 when the secret is shorter than the minimum length', async () => {
        vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', 'too-short');
        const res = await makeApp().request('/protected', {
            headers: { authorization: 'Bearer too-short' },
        });
        expect(res.status).toBe(503);
    });

    it('rejects a token that is a prefix of the secret (constant-time guard)', async () => {
        // A proper prefix of the secret — must reject.
        const res = await makeApp().request('/protected', {
            headers: { authorization: `Bearer ${VALID_SECRET.slice(0, -3)}` },
        });
        expect(res.status).toBe(401);
    });

    it('rejects a token that is longer than the secret', async () => {
        const res = await makeApp().request('/protected', {
            headers: { authorization: `Bearer ${VALID_SECRET}-extra` },
        });
        expect(res.status).toBe(401);
    });

    it('authenticates a caller when the stored secret has a trailing newline', async () => {
        // Regression for the 2026-07-20 rotation outage: base64 piped into
        // `gcloud secrets versions add --data-file=-` stores a trailing "\n"
        // in the secret. The middleware must trim the stored value at the
        // source so a caller presenting the un-newlined token still matches.
        vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', `${VALID_SECRET}\n`);
        const res = await makeApp().request('/protected', {
            headers: { authorization: `Bearer ${VALID_SECRET}` },
        });
        expect(res.status).toBe(200);
    });
});

/**
 * The caller split (launch audit blocker 1).
 *
 * One flat `SYSTEM_AUTH_TOKEN` in four Workers meant apps/public — the
 * anonymous capture surface, which needs exactly `system/rate-limit/check` —
 * held a secret that also minted creator sessions and granted paid tiers, and
 * apps/telephony held it behind unauthenticated Twilio webhooks.
 *
 * These cases are the two halves of the fix: the route allowlist, and the
 * per-caller secrets that collapse each caller's reach to it. The shared
 * secret the rollout fell back to is retired; the last block holds that.
 */
describe('requireSystemAuth caller allowlist', () => {
    const PUBLIC_SECRET = 'public-secret-abcdefghijklmnopqrstuvw';
    const TELEPHONY_SECRET = 'telephony-secret-abcdefghijklmnopqrs';


    describe('with distinct per-caller secrets', () => {
        beforeEach(() => {
            vi.stubEnv('SYSTEM_AUTH_TOKEN_PUBLIC', PUBLIC_SECRET);
            vi.stubEnv('SYSTEM_AUTH_TOKEN_TELEPHONY', TELEPHONY_SECRET);
        });

        it("lets a caller through on a route that names it", async () => {
            const res = await makeApp(['public']).request('/protected', {
                headers: { authorization: `Bearer ${PUBLIC_SECRET}` },
            });
            expect(res.status).toBe(200);
            expect((await res.json()).callers).toEqual(['public']);
        });

        it('401s a valid secret whose caller the route does not name', async () => {
            // apps/public presenting its own, entirely valid secret at
            // `system/auth/session`. This is the blocker: before the split the
            // same request was a 200 and a creator session.
            const res = await makeApp(['web']).request('/protected', {
                headers: { authorization: `Bearer ${PUBLIC_SECRET}` },
            });
            expect(res.status).toBe(401);
        });

        it('keeps telephony off routes it does not need', async () => {
            const res = await makeApp(['web']).request('/protected', {
                headers: { authorization: `Bearer ${TELEPHONY_SECRET}` },
            });
            expect(res.status).toBe(401);
        });

        it("is indistinguishable from an unknown secret, so a leak cannot map the surface", async () => {
            const refusedCaller = await makeApp(['web']).request('/protected', {
                headers: { authorization: `Bearer ${PUBLIC_SECRET}` },
            });
            const unknownSecret = await makeApp(['web']).request('/protected', {
                headers: { authorization: 'Bearer nobodys-secret-abcdefghijklmnopqrst' },
            });

            expect(refusedCaller.status).toBe(unknownSecret.status);
            expect(await refusedCaller.json()).toMatchObject({
                error: { message: (await unknownSecret.json()).error.message },
            });
        });

        it('503s when no secret is configured for anybody', async () => {
            vi.stubEnv('SYSTEM_AUTH_TOKEN_PUBLIC', undefined);
            vi.stubEnv('SYSTEM_AUTH_TOKEN_TELEPHONY', undefined);

            const res = await makeApp(['public']).request('/protected', {
                headers: { authorization: `Bearer ${PUBLIC_SECRET}` },
            });
            expect(res.status).toBe(503);
        });

        it('ignores a per-caller secret that is too short rather than accepting it', async () => {
            vi.stubEnv('SYSTEM_AUTH_TOKEN_PUBLIC', 'short');

            const res = await makeApp(['public']).request('/protected', {
                headers: { authorization: 'Bearer short' },
            });
            expect(res.status).toBe(401);
        });
    });

    describe('the retired shared SYSTEM_AUTH_TOKEN', () => {
        // Every caller fell back to this while the per-caller secrets were
        // rolled out. It is no longer read: a deploy that still has only it
        // fails closed, and the old value opens nothing next to the new ones.
        it('is not a configured secret on its own: 503', async () => {
            vi.stubEnv('SYSTEM_AUTH_TOKEN', VALID_SECRET);

            const res = await makeApp().request('/protected', {
                headers: { authorization: `Bearer ${VALID_SECRET}` },
            });
            expect(res.status).toBe(503);
        });

        it('authenticates nobody once caller secrets exist: 401', async () => {
            vi.stubEnv('SYSTEM_AUTH_TOKEN', VALID_SECRET);
            vi.stubEnv('SYSTEM_AUTH_TOKEN_PUBLIC', PUBLIC_SECRET);

            const res = await makeApp().request('/protected', {
                headers: { authorization: `Bearer ${VALID_SECRET}` },
            });
            expect(res.status).toBe(401);
        });
    });
});
