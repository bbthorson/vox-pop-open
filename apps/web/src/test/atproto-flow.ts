import { OAuthClient } from '@atproto/oauth-client';
import { vi } from 'vitest';

/**
 * Stand-ins for the two things an AT Protocol sign-in talks to, so route tests
 * can run the real `@bbthorson/atproto-cf-auth` flow end to end: start a
 * sign-in on one route, finish it on the callback.
 *
 * - {@link fakePds}: the user's authorization server. `authorize` answers with
 *   a URL and remembers the state the library gave it; `callback` hands that
 *   state back with a session for `did`, as a real token exchange would.
 * - {@link fakeBff}: the BFF's system endpoints, behind a stubbed `fetch`. The
 *   sign-in store (`atproto-state`) is an in-memory map; the rest answer
 *   success unless a test overrides them.
 */

export const PDS_AUTHORIZE_URL = 'https://bsky.social/oauth/authorize?request_uri=x';

export function fakePds(did = 'did:plc:abc', handle = 'brad.bsky.social') {
    let lastState: string | undefined;
    const signOut = vi.fn(async () => undefined);
    const authorize = vi.spyOn(OAuthClient.prototype, 'authorize').mockImplementation(async (_input, options) => {
        lastState = options?.state ?? undefined;
        return new URL(PDS_AUTHORIZE_URL);
    });
    const callback = vi.spyOn(OAuthClient.prototype, 'callback').mockImplementation(async () => ({
        session: { did, signOut } as never,
        state: lastState ?? null,
    }));
    vi.spyOn(OAuthClient.prototype, 'identityResolver', 'get').mockReturnValue({
        resolve: async () => ({ did, handle, pds: new URL('https://pds.example') }),
    } as never);
    return { authorize, callback, signOut };
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export const signinOk = (uid = 'u1') => json({ success: true, data: { uid, isNewUser: false } });

export const sessionOk = (extra: Record<string, unknown> = {}) =>
    json({
        success: true,
        data: {
            sessionJwt: 'session-jwt-val',
            sessionExpiresAt: new Date(Date.now() + 900_000).toISOString(),
            accessToken: 'session-jwt-val',
            accessExpiresAt: new Date(Date.now() + 900_000).toISOString(),
            refreshToken: 'vpr_refresh123',
            refreshExpiresAt: new Date(Date.now() + 432_000_000).toISOString(),
            audience: 'creator',
            ...extra,
        },
    });

export interface BffCall {
    url: string;
    method: string;
    body: unknown;
}

export function fakeBff(
    routes: Partial<{
        signin: () => Response;
        session: () => Response;
        handoff: () => Response;
        linkConsume: () => Response;
        blueskyIdentity: () => Response;
    }> = {},
) {
    const calls: BffCall[] = [];
    const states = new Map<string, unknown>();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input instanceof Request ? input.url : input);
        const method = init.method ?? 'GET';
        const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
        calls.push({ url, method, body });

        const stateKey = url.split('/api/v1/system/atproto-state/')[1];
        if (stateKey !== undefined) {
            const key = decodeURIComponent(stateKey);
            if (method === 'GET') {
                return states.has(key) ? json({ success: true, data: { state: states.get(key) } }) : json({ success: false }, 404);
            }
            if (method === 'PUT') states.set(key, (body as { state: unknown }).state);
            if (method === 'DELETE') states.delete(key);
            return json({ success: true, data: null });
        }
        if (url.endsWith('/api/v1/system/atproto/signin')) return (routes.signin ?? signinOk)();
        if (url.includes('/api/v1/system/auth/session')) return (routes.session ?? sessionOk)();
        if (url.endsWith('/api/v1/system/atproto-handoff/responder-link/consume')) {
            return (routes.linkConsume ?? (() => json({ success: true, data: { uid: 'phone-u1' } })))();
        }
        if (url.includes('/bluesky-identity')) {
            return (routes.blueskyIdentity ?? (() => json({ success: true, data: null })))();
        }
        // Both handoff stores: mobile's `/atproto-handoff/:code` and the replier's `/responder/:code`.
        if (url.includes('/api/v1/system/atproto-handoff/')) {
            return (routes.handoff ?? (() => json({ success: true, data: null })))();
        }
        throw new Error(`fakeBff: unexpected fetch ${method} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    /** Calls to one system endpoint, by path fragment. */
    const callsTo = (fragment: string) => calls.filter((call) => call.url.includes(fragment));
    return { calls, callsTo, states };
}

/** `Set-Cookie` values on a response, as name → { value, attributes }. */
export function setCookies(res: Response): Record<string, { value: string; attributes: string }> {
    const out: Record<string, { value: string; attributes: string }> = {};
    for (const line of res.headers.getSetCookie()) {
        const [pair = '', ...attributes] = line.split(';');
        const eq = pair.indexOf('=');
        out[pair.slice(0, eq).trim()] = {
            value: decodeURIComponent(pair.slice(eq + 1)),
            attributes: attributes.join(';').toLowerCase(),
        };
    }
    return out;
}

/** The `name=value` pairs a browser would send back from a response's cookies. */
export function cookieHeader(res: Response): string {
    return Object.entries(setCookies(res))
        .filter(([, cookie]) => cookie.value !== '')
        .map(([name, cookie]) => `${name}=${encodeURIComponent(cookie.value)}`)
        .join('; ');
}
