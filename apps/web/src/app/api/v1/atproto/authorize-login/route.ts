import { NextRequest } from 'next/server';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { z } from 'zod';
import type { AuthorizeResult } from '@bbthorson/atproto-cf-auth/server';
import { MOBILE_CALLBACK_PATH, canonicalRequest, getAtprotoAuth } from '@/lib/atproto/auth';
import logger from '@vox-pop/bff-client/logger';

export const dynamic = 'force-dynamic';

const BodySchema = z.object({
    handle: z.string().trim().min(3, 'Handle is required').max(256),
    /** Present only for apps/mobile — see the `login-mobile` note below. */
    client: z.literal('mobile').optional(),
    /**
     * The mobile handoff secret. 32 random bytes base64url is 43 chars; the
     * floor sits below that so a future encoding change doesn't start
     * rejecting valid verifiers, while still refusing a guessable value.
     * Mirrors `VERIFIER_MIN_LENGTH` in the BFF's `system-atproto-handoff.ts`.
     */
    verifier: z.string().min(32).max(512).optional(),
});

/**
 * POST /api/v1/atproto/authorize-login
 *
 * Initiates an AT Protocol OAuth flow for unauthenticated login — the user
 * is NOT required to have an active session.
 *
 * Returns the PDS authorization URL; the caller redirects the user there.
 *
 * ## The browser flow
 *
 * Runs on `@bbthorson/atproto-cf-auth` (`lib/atproto/auth.ts`): `authorize`
 * normalises and checks the handle, keeps `{ mode: 'login' }` as the flow's
 * context, and returns the nonce cookie that ties the callback to this browser
 * (login CSRF, RFC 6749 § 10.12). The callback hands the verified DID to
 * `onSignIn`, which issues the session.
 *
 * ## `client: 'mobile'`
 *
 * apps/mobile drives the same ceremony through an in-app browser, but can't
 * read the HttpOnly cookie the `'login'` mode finishes with (see the callback
 * route). Passing `client: 'mobile'` plus a `verifier` switches the callback to
 * `mode: 'login-mobile'`, which hands the app a one-time code over the
 * `voxpop://auth/callback` deep link instead.
 *
 * **The verifier is safe in the flow's context.** The library keeps it sealed
 * beside the OAuth state in the BFF's `atproto_oauth_states`, and only a random
 * key goes on the wire, so it never reaches the PDS or the browser.
 */
export async function POST(req: NextRequest) {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.auth);
    if (rateLimitResult) return rateLimitResult;

    let body: unknown;
    try {
        body = await req.json();
    } catch {
        return jsonError('Invalid JSON body', 400);
    }

    const validation = BodySchema.safeParse(body);
    if (!validation.success) {
        return jsonError('Invalid handle', 400);
    }

    const { handle, client: callerClient, verifier } = validation.data;

    if (callerClient !== 'mobile') return authorizeBrowser(req, handle);
    // A mobile flow without a verifier can't complete the handoff — the
    // exchange would have nothing to authenticate against. Reject here rather
    // than let it fail three hops later at `exchange-code`.
    if (!verifier) return jsonError('verifier is required for the mobile flow', 400);

    // apps/mobile authorizes from its own fetch client and completes in an
    // in-app browser: two cookie jars, so a nonce cookie can't bind it. Its
    // binding is the `verifier`, kept in the flow's sealed context and
    // presented again at `/exchange-code`. It returns to its own redirect URI,
    // so even a failure the callback can't read the state of ends in a deep link.
    const result = await getAtprotoAuth().authorize(canonicalRequest(req), {
        handle,
        callbackPath: MOBILE_CALLBACK_PATH,
        bindToBrowser: false,
        context: { mode: 'login-mobile', verifier },
    });
    return authorizeResponse(result, handle);
}

/**
 * A creator signing in from a browser, on the library. Its errors keep the
 * shapes the widget already reads: `handle-not-found` with a hint, 400 for a
 * malformed handle, 502 for an upstream that wouldn't start the flow.
 */
async function authorizeBrowser(req: NextRequest, handle: string) {
    const result = await getAtprotoAuth().authorize(canonicalRequest(req), {
        handle,
        context: { mode: 'login' },
    });
    return authorizeResponse(result, handle);
}

/** The route's answer for either flow: the URL (and any cookie), or an error. */
function authorizeResponse(result: AuthorizeResult, handle: string) {
    if (result.ok) {
        const res = jsonData({ url: result.url });
        for (const cookie of result.cookies) res.headers.append('Set-Cookie', cookie);
        return res;
    }
    if (result.error === 'handle_not_found') return handleNotFound(handle);
    if (result.error === 'invalid_handle') return jsonError('Invalid handle', 400);
    logger.error({ err: result.cause, error: result.error, handle }, '[AT Proto] authorize-login failed');
    return jsonError('Failed to start sign-in', result.status);
}

/**
 * A handle that doesn't resolve is the user's typo, not our upstream failing.
 * Answering 502 for a typo is what made a mistyped handle read as a Bluesky
 * outage in the browser console (the widget only saw a status code and said
 * "try again"), which cost a real debugging session.
 */
function handleNotFound(handle: string) {
    // `bsky.app` is the WEB CLIENT's domain; handles on the default PDS are
    // `*.bsky.social`. Typing the domain you visit rather than the one your
    // handle ends in is the single most common way to land here, so name the
    // fix instead of a generic "check the spelling".
    const meantBskySocial = /\.bsky\.app$/i.test(handle);
    const hint = meantBskySocial
        ? `Did you mean ${handle.replace(/\.bsky\.app$/i, '.bsky.social')}? (bsky.app is the website; handles end in bsky.social.)`
        : 'Check the spelling — handles include the full domain, e.g. you.bsky.social.';
    return jsonError(`We couldn't find the account "${handle}". ${hint}`, 400, 'handle-not-found');
}
