import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { SESSION_AUDIENCES, type SessionAudience } from '@vox-pop/shared';

/**
 * The session-tier gate on `requireAuth()`.
 *
 * ## Why this file exists
 *
 * `packages/shared/auth-tokens.ts` has said since credential collapse that a
 * responder "can never reach a creator's inbox", and until 2026-09 nothing in
 * this service enforced it: the verifier accepted every audience and no route
 * or middleware read `.audience`. The pre-launch audit found the consequence —
 * a 12-hour, unrevocable responder token minted from a phone OTP was accepted
 * on the reply feed, search, download, profile edits, organisations, connectors
 * and people. Whoever received SMS for a creator's linked number held their
 * whole inbox.
 *
 * The gap survived because the suite proved nothing about tiers: every route
 * test mocked `verifyToken` to resolve a session object, and several cast one
 * with no `audience` field at all through `as Awaited<...>`. A contract that no
 * test can fail is a comment.
 *
 * So the assertions here are about the DEFAULT, not about any one route. That a
 * responder is refused on `/replies/feed` is worth knowing; that a route added
 * next week is refused without its author doing anything is the property that
 * actually holds the line, and it is the first test below.
 */

vi.mock('../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));

// Only the disabled-account read `requireAuth` makes for responder sessions.
// Resolves `undefined` (falsy) after `resetAllMocks`, so every other test sees
// an account that is not disabled.
vi.mock('../lib/ports/bindings.js', () => ({ getAccountBlock: vi.fn() }));

const { requireAuth, optionalAuth } = await import('./auth.js');
const { getAccountBlock } = await import('../lib/ports/bindings.js');
const { sessionVerifier } = await import('../lib/auth/session-verifier.js');

/** Stand in for a real signed token: the verifier is mocked, the tier is not. */
function sessionOf(audience: SessionAudience, uid = 'u-1') {
    vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid, audience });
}

/**
 * A route mounted exactly as a real one is. `requestId` is set by a stub
 * because `errorEnvelope` reads it and the request-id middleware is not what is
 * under test here.
 */
function routeWith(...args: Parameters<typeof requireAuth>) {
    const app = new Hono();
    app.use('*', async (c, next) => {
        c.set('requestId', 'req-test');
        return next();
    });
    app.get('/thing', requireAuth(...args), (c) =>
        c.json({ success: true as const, data: { viewer: c.get('viewerUid') } }),
    );
    return app;
}

const withToken = { headers: { authorization: 'Bearer t' } };

beforeEach(() => {
    vi.resetAllMocks();
});

describe('optionalAuth() audience gate', () => {
    /** Same shape as `routeWith`, on the optional variant. */
    function optionalRouteWith(...args: Parameters<typeof optionalAuth>) {
        const app = new Hono();
        app.use('*', async (c, next) => {
            c.set('requestId', 'req-test');
            return next();
        });
        app.get('/thing', optionalAuth(...args), (c) =>
            c.json({ success: true as const, data: { viewer: c.get('viewerUid') } }),
        );
        return app;
    }

    it('treats a responder as anonymous rather than 403ing it', async () => {
        // The route has a public branch, so "you are nobody" is the honest
        // answer — a 403 would break a page that works fine signed out.
        sessionOf('responder', 'u-responder');
        const res = await optionalRouteWith().request('/thing', withToken);

        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ data: { viewer: null } });
    });

    it('is why this matters: a responder token can carry a CREATOR uid', async () => {
        // `/auth/otp/verify` mints a responder session for whatever uid owns the
        // number that received the code — a creator's uid, once they link their
        // phone. These routes hand an owner the owner-tier view of their own
        // content, so resolving that token to a viewer would read a creator's
        // own prompts at owner tier through the public door.
        sessionOf('responder', 'u-creator-who-linked-their-phone');
        const res = await optionalRouteWith().request('/thing', withToken);

        expect(await res.json()).toMatchObject({ data: { viewer: null } });
    });

    it('still resolves a creator to a viewer', async () => {
        sessionOf('creator');
        const res = await optionalRouteWith().request('/thing', withToken);

        expect(await res.json()).toMatchObject({ data: { viewer: 'u-1' } });
    });

    it('is anonymous for an unauthenticated caller, as it always was', async () => {
        const res = await optionalRouteWith().request('/thing');

        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ data: { viewer: null } });
    });
});

describe('requireAuth() audience gate', () => {
    it('defaults to creator-only, so a new route is closed to responders by omission', async () => {
        sessionOf('responder');
        const res = await routeWith().request('/thing', withToken);

        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({
            success: false,
            error: { code: 'audience_not_permitted' },
        });
    });

    it('lets a creator through the default', async () => {
        sessionOf('creator');
        const res = await routeWith().request('/thing', withToken);

        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ data: { viewer: 'u-1' } });
    });

    it('lets a responder through a route that opts the tier in', async () => {
        sessionOf('responder', 'u-responder');
        const app = routeWith({ audiences: ['creator', 'responder'] });
        const res = await app.request('/thing', withToken);

        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ data: { viewer: 'u-responder' } });
    });

    it('leaves no viewer on the context when it refuses', async () => {
        // A handler that reads `c.var` defensively must not see the uid of a
        // caller this middleware just rejected. The 403 short-circuits, so this
        // only matters if someone later moves the check — which is exactly when
        // a test is worth having.
        sessionOf('responder', 'u-responder');
        const app = new Hono();
        let seen: string | null | undefined = 'unset';
        app.use('*', async (c, next) => {
            c.set('requestId', 'req-test');
            await next();
            seen = c.get('viewerUid');
        });
        app.get('/thing', requireAuth(), (c) => c.json({ success: true as const, data: {} }));

        await app.request('/thing', withToken);
        expect(seen).toBeNull();
    });

    it('401s a missing credential before it ever looks at the tier', async () => {
        // Order matters for the message a client gets: "sign in" and "wrong
        // kind of session" are different problems with different fixes.
        const res = await routeWith().request('/thing');

        expect(res.status).toBe(401);
        expect(vi.mocked(sessionVerifier.verifyToken)).not.toHaveBeenCalled();
    });

    it('401s an invalid credential rather than 403ing it', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockRejectedValue(new Error('bad token'));
        const res = await routeWith().request('/thing', withToken);

        expect(res.status).toBe(401);
    });

    it('names the accepted tiers in the message, so a client can tell this from an ownership 403', async () => {
        sessionOf('responder');
        const res = await routeWith().request('/thing', withToken);
        const body = (await res.json()) as { error: { message: string } };

        expect(body.error.message).toContain('creator');
    });

    it('refuses an audience that is not one we mint at all', async () => {
        // `VerifiedSession.audience` is typed and total, so this cannot happen
        // through the real verifier. It is asserted because the check is an
        // allowlist rather than a denylist, and the difference only shows up
        // against a value nobody enumerated.
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({
            uid: 'u-1',
            audience: 'something-else' as unknown as SessionAudience,
        });
        const res = await routeWith({ audiences: ['creator', 'responder'] }).request(
            '/thing',
            withToken,
        );

        expect(res.status).toBe(403);
    });

    it('refuses an api-key token by default', async () => {
        // The third tier (2026-10): a token exchanged for a personal API key.
        // "Refused everywhere unless a route names it" is the decision, so a
        // leaked key reaches the export route and nothing added after it.
        sessionOf('api');
        const res = await routeWith().request('/thing', withToken);
        expect(res.status).toBe(403);

        const optedIn = await routeWith({ audiences: ['creator', 'api'] }).request('/thing', withToken);
        expect(optedIn.status).toBe(200);
    });

    it('covers every audience the wire contract defines', () => {
        // If another tier is ever added to SESSION_AUDIENCES, this fails and
        // whoever added it has to decide what the default does with it —
        // rather than it silently inheriting "refused everywhere".
        expect(Object.keys(SESSION_AUDIENCES).sort()).toEqual(['api', 'creator', 'responder']);
    });
});

describe('a disabled account', () => {
    it('is refused on a responder session, whose token outlives the refresh cut', async () => {
        sessionOf('responder', 'u-disabled');
        vi.mocked(getAccountBlock).mockResolvedValue('disabled');

        const res = await routeWith({ audiences: ['creator', 'responder'] }).request('/thing', {
            headers: { authorization: 'Bearer t' },
        });

        expect(res.status).toBe(403);
        expect((await res.json()).error.code).toBe('account_disabled');
        expect(getAccountBlock).toHaveBeenCalledWith('u-disabled');
    });

    it('refuses a deactivated responder session', async () => {
        sessionOf('responder', 'u-deactivated');
        vi.mocked(getAccountBlock).mockResolvedValue('deactivated');

        const res = await routeWith({ audiences: ['creator', 'responder'] }).request('/thing', {
            headers: { authorization: 'Bearer t' },
        });

        expect(res.status).toBe(403);
        expect((await res.json()).error.code).toBe('account_deactivated');
    });

    it('is not looked up for a creator session', async () => {
        sessionOf('creator');

        const res = await routeWith().request('/thing', { headers: { authorization: 'Bearer t' } });

        expect(res.status).toBe(200);
        expect(getAccountBlock).not.toHaveBeenCalled();
    });

    it('fails open when the lookup itself fails', async () => {
        sessionOf('responder');
        vi.mocked(getAccountBlock).mockRejectedValue(new Error('database blip'));

        const res = await routeWith({ audiences: ['responder'] }).request('/thing', {
            headers: { authorization: 'Bearer t' },
        });

        expect(res.status).toBe(200);
    });
});
