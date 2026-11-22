import { NextRequest } from 'next/server';
import { z } from 'zod';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import logger from '@vox-pop/bff-client/logger';
import { canonicalRequest, getAtprotoAuth } from '@/lib/atproto/auth';
import { isResponderReturnPath, responderRedirect } from '@/lib/atproto/responder-handoff';

export const dynamic = 'force-dynamic';

const FormSchema = z.object({
    handle: z.string().trim().min(3).max(256),
    /** Same floor as the mobile handoff's verifier; see `authorize-login`. */
    verifier: z.string().min(32).max(512),
    returnTo: z.string().refine(isResponderReturnPath),
});

/**
 * POST /api/v1/atproto/authorize-responder
 *
 * Starts AT Protocol sign-in for a **replier** on the capture surface. The
 * whole flow is described in `lib/atproto/responder-handoff.ts`.
 *
 * ## A form POST, answered with a redirect
 *
 * apps/public submits an ordinary `<form method="post">` from
 * `voxpop.audio`, and this answers 303 to the PDS. A top-level navigation needs
 * no CORS, and the verifier travels in the request body rather than a URL. A
 * forged form can only start a ceremony that ends at the visitor's own PDS
 * consent screen; the code it produces is useless without the verifier, which
 * only the starting browser holds.
 *
 * Every failure goes back to the prompt page as `#atproto_error=…`, never to
 * the dashboard's `/login`: a replier never meant to be here.
 *
 * The verifier is carried in the flow's `context`, which
 * `@bbthorson/atproto-cf-auth` keeps sealed in its store beside the OAuth state
 * (`lib/atproto/auth.ts`), so it never reaches the PDS or the browser. The
 * callback hands it to `onSignIn`, which parks the uid under a one-time code.
 */
export async function POST(req: NextRequest) {
    let form: FormData;
    try {
        form = await req.formData();
    } catch {
        return responderRedirect(undefined, { atproto_error: 'invalid_request' });
    }

    const parsed = FormSchema.safeParse({
        handle: form.get('handle'),
        verifier: form.get('verifier'),
        returnTo: form.get('returnTo'),
    });
    const returnTo = form.get('returnTo');
    if (!parsed.success) {
        return responderRedirect(returnTo, { atproto_error: 'invalid_request' });
    }

    // The JSON 429 the helper builds is no use to a navigation; send the
    // replier back with a reason instead.
    const limited = await rateLimit(req, RATE_LIMITS.auth);
    if (limited) {
        return responderRedirect(returnTo, { atproto_error: 'rate_limited' });
    }

    const { handle, verifier } = parsed.data;
    // Unbound: the nonce cookie would live on this origin while the code is
    // redeemed on apps/public's, so the binding to the starting browser is the
    // verifier, carried in the flow's context and checked at redemption.
    const result = await getAtprotoAuth().authorize(canonicalRequest(req), {
        handle,
        bindToBrowser: false,
        context: { mode: 'login-responder', verifier, returnTo: parsed.data.returnTo },
    });
    if (result.ok) return Response.redirect(result.url, 303);
    if (result.error === 'handle_not_found' || result.error === 'invalid_handle') {
        return responderRedirect(returnTo, { atproto_error: 'handle_not_found' });
    }
    logger.error({ err: result.cause, error: result.error, handle }, '[AT Proto] authorize-responder failed');
    return responderRedirect(returnTo, { atproto_error: 'authorize_failed' });
}
