import { NextRequest } from 'next/server';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { atprotoMobileRedirectUri, getAtprotoOAuthClient, resolveAtprotoBaseUrl } from '@/lib/atproto/client';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { z } from 'zod';
import { attachOAuthNonce, createOAuthNonce } from '@/lib/atproto/oauth-nonce';
import logger from '@vox-pop/bff-client/logger';

export const dynamic = 'force-dynamic';

const BodySchema = z.object({
    handle: z.string().min(3, 'Handle is required'),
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
 * is NOT required to have an active Firebase session. Encodes
 * `{ mode: 'login', handle }` in the state parameter so the callback
 * can distinguish this from the "connect Bluesky to existing account" flow.
 *
 * Returns the PDS authorization URL; the caller redirects the user there.
 *
 * ## `client: 'mobile'`
 *
 * apps/mobile drives the same ceremony through an in-app browser, but can't
 * read the HttpOnly cookie the `'login'` mode finishes with (see the callback
 * route). Passing `client: 'mobile'` plus a `verifier` switches the callback to
 * `mode: 'login-mobile'`, which hands the app a one-time code over the
 * `voxpop://auth/callback` deep link instead.
 *
 * **The verifier is safe to carry in `state`.** `@atproto/oauth-client` stores
 * `options.state` server-side as `appState` in the stateStore (our BFF's
 * `atproto_oauth_states` collection) and puts only a random nonce on the wire,
 * so it never reaches the PDS.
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

    // A mobile flow without a verifier can't complete the handoff — the
    // exchange would have nothing to authenticate against. Reject here rather
    // than let it fail three hops later at `exchange-code`.
    if (callerClient === 'mobile' && !verifier) {
        return jsonError('verifier is required for the mobile flow', 400);
    }

    try {
        const isMobile = callerClient === 'mobile';
        // apps/mobile authorizes against the dashboard origin unconditionally:
        // its deep-link handoff is registered there, and no mobile client signs
        // into the operator console. Everything else runs as the client for the
        // origin the request arrived on.
        const client = getAtprotoOAuthClient(
            isMobile ? APP_CONFIG.BASE_URL : resolveAtprotoBaseUrl(req),
        );
        // The browser flow gets a nonce cookie binding the callback to this
        // user agent (`oauth-nonce.ts`); the mobile flow already has a binding
        // of the same shape in `verifier`, and could not use a cookie anyway —
        // it authorizes from the app's fetch client and completes in an in-app
        // browser, which are different cookie jars.
        const nonce = isMobile ? undefined : createOAuthNonce();
        const statePayload = isMobile
            ? JSON.stringify({ mode: 'login-mobile', handle, verifier })
            : JSON.stringify({ mode: 'login', handle, nonce });
        const state = Buffer.from(statePayload).toString('base64url');
        // Mobile authorizes against its own registered redirect URI so the
        // callback can dispatch on path — see ATPROTO_MOBILE_CALLBACK_PATH.
        // Omitting it for the browser flow leaves `redirect_uris[0]` in play,
        // which is the behaviour that shipped.
        const url = await client.authorize(handle, {
            scope: 'atproto',
            state,
            ...(isMobile ? { redirect_uri: atprotoMobileRedirectUri() } : {}),
        });
        const res = jsonData({ url: url.toString() });
        if (nonce) attachOAuthNonce(res, nonce, req.nextUrl.protocol === 'https:');
        return res;
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to initiate Bluesky login';
        // A handle that doesn't resolve is the user's typo, not our upstream
        // failing — `@atproto/oauth-client-node` throws the same shape for both,
        // so split on the message. Answering 502 for a typo is what made a
        // mistyped handle read as a Bluesky outage in the browser console
        // (the widget only saw a status code and said "try again"), which cost
        // a real debugging session.
        if (/resolve identity|resolve handle/i.test(message)) {
            // `bsky.app` is the WEB CLIENT's domain; handles on the default PDS
            // are `*.bsky.social`. Typing the domain you visit rather than the
            // one your handle ends in is the single most common way to land
            // here, so name the fix instead of a generic "check the spelling".
            const meantBskySocial = /\.bsky\.app$/i.test(handle);
            const hint = meantBskySocial
                ? `Did you mean ${handle.replace(/\.bsky\.app$/i, '.bsky.social')}? (bsky.app is the website; handles end in bsky.social.)`
                : 'Check the spelling — handles include the full domain, e.g. you.bsky.social.';
            return jsonError(
                `We couldn't find the Bluesky account "${handle}". ${hint}`,
                400,
                'handle-not-found',
            );
        }
        // Log before answering: this route catches everything, so without this
        // line a failed sign-in leaves no trace in Workers Logs and the only
        // copy of the reason is a response body nobody sees on a phone.
        logger.error({ err: error, handle }, '[AT Proto] authorize-login failed');
        return jsonError(message, 502);
    }
}
