import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Hono } from 'hono';
import { requireSystemAuth, SYSTEM_CALLERS, type SystemCaller } from './system-auth.js';
import { requestId } from './request-id.js';

/**
 * Tests for the shared-secret system-auth middleware. Built fresh per
 * test because the middleware reads `process.env.SYSTEM_AUTH_TOKEN` at
 * request time — each test sets/clears the env to keep cases isolated.
 */

process.env.LOG_LEVEL = 'silent';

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
    const originalToken = process.env.SYSTEM_AUTH_TOKEN;

    beforeEach(() => {
        process.env.SYSTEM_AUTH_TOKEN = VALID_SECRET;
    });

    afterEach(() => {
        if (originalToken === undefined) {
            delete process.env.SYSTEM_AUTH_TOKEN;
        } else {
            process.env.SYSTEM_AUTH_TOKEN = originalToken;
        }
        // Every per-caller secret too — these tests set them individually and
        // a leaked one would silently authenticate the next test's caller.
        for (const envVar of Object.values(SYSTEM_CALLERS)) delete process.env[envVar];
    });

    it('returns 200 when the bearer matches SYSTEM_AUTH_TOKEN', async () => {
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

    it('returns 503 (fail-closed) when SYSTEM_AUTH_TOKEN env var is unset', async () => {
        delete process.env.SYSTEM_AUTH_TOKEN;
        const res = await makeApp().request('/protected', {
            headers: { authorization: 'Bearer anything' },
        });
        expect(res.status).toBe(503);
    });

    it('returns 503 when SYSTEM_AUTH_TOKEN is empty string', async () => {
        process.env.SYSTEM_AUTH_TOKEN = '';
        const res = await makeApp().request('/protected', {
            headers: { authorization: 'Bearer anything' },
        });
        expect(res.status).toBe(503);
    });

    it('returns 503 when SYSTEM_AUTH_TOKEN is only whitespace', async () => {
        // Trimmed to empty ⇒ same fail-closed path as an unset var.
        process.env.SYSTEM_AUTH_TOKEN = '   \n';
        const res = await makeApp().request('/protected', {
            headers: { authorization: 'Bearer anything' },
        });
        expect(res.status).toBe(503);
    });

    it('returns 503 when SYSTEM_AUTH_TOKEN is shorter than the minimum length', async () => {
        process.env.SYSTEM_AUTH_TOKEN = 'too-short';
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
        process.env.SYSTEM_AUTH_TOKEN = `${VALID_SECRET}\n`;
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
 * These cases are the two halves of the fix: the route allowlist, which works
 * with no new secrets at all, and the per-caller secrets that then collapse
 * each caller's reach.
 */
describe('requireSystemAuth caller allowlist', () => {
    const PUBLIC_SECRET = 'public-secret-abcdefghijklmnopqrstuvw';
    const TELEPHONY_SECRET = 'telephony-secret-abcdefghijklmnopqrs';

    const originalToken = process.env.SYSTEM_AUTH_TOKEN;

    afterEach(() => {
        if (originalToken === undefined) {
            delete process.env.SYSTEM_AUTH_TOKEN;
        } else {
            process.env.SYSTEM_AUTH_TOKEN = originalToken;
        }
        for (const envVar of Object.values(SYSTEM_CALLERS)) delete process.env[envVar];
    });

    describe('with distinct per-caller secrets', () => {
        beforeEach(() => {
            delete process.env.SYSTEM_AUTH_TOKEN;
            process.env.SYSTEM_AUTH_TOKEN_PUBLIC = PUBLIC_SECRET;
            process.env.SYSTEM_AUTH_TOKEN_TELEPHONY = TELEPHONY_SECRET;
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
            delete process.env.SYSTEM_AUTH_TOKEN_PUBLIC;
            delete process.env.SYSTEM_AUTH_TOKEN_TELEPHONY;

            const res = await makeApp(['public']).request('/protected', {
                headers: { authorization: `Bearer ${PUBLIC_SECRET}` },
            });
            expect(res.status).toBe(503);
        });

        it('ignores a per-caller secret that is too short rather than accepting it', async () => {
            process.env.SYSTEM_AUTH_TOKEN_PUBLIC = 'short';

            const res = await makeApp(['public']).request('/protected', {
                headers: { authorization: 'Bearer short' },
            });
            expect(res.status).toBe(401);
        });
    });

    describe('during the shared-secret fallback', () => {
        // The rollout state: the allowlist is live, no new secrets exist yet.
        // Every caller resolves to the legacy value, so the token identifies as
        // all of them and the route list is what does the work.
        beforeEach(() => {
            process.env.SYSTEM_AUTH_TOKEN = VALID_SECRET;
        });

        it('still authenticates every caller on a route that names any of them', async () => {
            const res = await makeApp(['telephony']).request('/protected', {
                headers: { authorization: `Bearer ${VALID_SECRET}` },
            });
            expect(res.status).toBe(200);
        });

        it('narrows a caller as soon as it has a secret of its own', async () => {
            // The point of the sequencing: provisioning apps/public's secret
            // and pointing it at the new value collapses its reach, with no
            // change to any other caller and no BFF deploy.
            process.env.SYSTEM_AUTH_TOKEN_PUBLIC = PUBLIC_SECRET;

            const onItsRoute = await makeApp(['public']).request('/protected', {
                headers: { authorization: `Bearer ${PUBLIC_SECRET}` },
            });
            const elsewhere = await makeApp(['web']).request('/protected', {
                headers: { authorization: `Bearer ${PUBLIC_SECRET}` },
            });

            expect(onItsRoute.status).toBe(200);
            expect(elsewhere.status).toBe(401);
        });
    });
});
