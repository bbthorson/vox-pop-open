import { NextRequest } from 'next/server';
import { canonicalRequest, getAtprotoAuth } from '@/lib/atproto/auth';
import { withCallbackReplay } from '@/lib/atproto/mobile-callback-replay';
import { deepLinkRedirect } from '@/lib/atproto/mobile-handoff';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/atproto/callback/mobile
 *
 * Where apps/mobile's in-app browser comes back from the user's authorization
 * server. `@bbthorson/atproto-cf-auth` (`lib/atproto/auth.ts`) checks the code
 * and the state, revokes the OAuth tokens, and hands the verified DID to
 * `onSignIn`, which finds or creates the user, mints the session JWT pair, parks
 * it under a one-time code only the app's `verifier` redeems, and answers with a
 * `voxpop://auth/callback?code=…` deep link.
 *
 * **Every answer from this path is a deep link,** failures included: an in-app
 * browser shown a web page hangs, because `openAuthSessionAsync` resolves only
 * on the registered deep link or a manual dismiss. That is why mobile has its
 * own redirect URI: `onSignInError` knows it is serving the app from the path
 * alone, even when the flow's state couldn't be read. The vocabulary the app
 * reads: `?code=` on success; `?error=cancelled` for a refused consent; which
 * check failed for a callback that couldn't be completed
 * (`mobileCallbackFailureReason` in `lib/atproto/auth.ts`); and the BFF's
 * reasons for a sign-in or mint that failed. The verifier and the credentials never
 * travel over the deep link.
 */
export async function GET(req: NextRequest) {
    // A repeat of this URL replays the first answer instead of failing on a
    // state the first one consumed. See `mobile-callback-replay.ts`.
    return withCallbackReplay(req.nextUrl.searchParams.get('state'), async () => {
        const response = await getAtprotoAuth().handle(canonicalRequest(req));
        // `handle` answers every callback path it was given; null would mean the
        // route and the library disagree about the path, a deploy bug.
        return response ?? deepLinkRedirect({ error: 'invalid_session' });
    });
}
