import { NextRequest, NextResponse } from 'next/server';
import { canonicalRequest, getAtprotoAuth } from '@/lib/atproto/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/atproto/callback
 *
 * Where a browser comes back from the user's authorization server, for both
 * browser flows. `@bbthorson/atproto-cf-auth` (`lib/atproto/auth.ts`) checks the
 * code, the state and the nonce cookie that ties the callback to the browser
 * that started it (login CSRF, RFC 6749 § 10.12; the responder flow is bound
 * by its verifier instead), revokes the OAuth tokens, and hands the verified
 * DID to `onSignIn`, which dispatches on the flow's context:
 *
 *   - **`'login'`:** a creator signing in. Finds or creates the user for this
 *     DID through the BFF, completes the login **on this request** (uid →
 *     session JWT + refresh token) and redirects to `/` already signed in.
 *
 *   - **`'login-responder'`:** a replier on the capture surface (apps/public)
 *     proving who they are instead of by SMS code. Parks the uid under a
 *     one-time code at the BFF and sends the browser back to the prompt page
 *     with the code in the fragment. See `lib/atproto/responder-handoff.ts`.
 *
 * Anything else, including a ceremony with no recognized mode, is refused with
 * a `/login` error rather than acted on. Failures before `onSignIn` (a refused
 * consent, an expired or replayed code, another browser's callback) go through
 * `onSignInError`, back to `/login` or the prompt page.
 *
 * apps/mobile comes back to `/callback/mobile`, its own route, still on
 * `@atproto/oauth-client-node`.
 */
export async function GET(req: NextRequest) {
    const response = await getAtprotoAuth().handle(canonicalRequest(req));
    // `handle` answers every callback it's given; null would mean the route and
    // the library disagree about the path, which is a deploy bug, not a user's.
    return response ?? NextResponse.redirect(new URL('/login?error=atproto_callback_failed', req.url));
}
