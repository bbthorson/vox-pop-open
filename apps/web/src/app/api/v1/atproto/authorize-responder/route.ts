import { NextRequest } from 'next/server';
import { z } from 'zod';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import logger from '@vox-pop/bff-client/logger';
import { getAtprotoOAuthClient } from '@/lib/atproto/client';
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
 * The verifier is carried in `state`, which `@atproto/oauth-client` keeps
 * server-side as appState (see `authorize-login`), so it never reaches the PDS.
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
    try {
        // `APP_CONFIG.BASE_URL`, not the request's host: the callback has to be
        // the one registered in the client metadata, whatever origin posted.
        const client = getAtprotoOAuthClient(APP_CONFIG.BASE_URL);
        const state = Buffer.from(
            JSON.stringify({ mode: 'login-responder', handle, verifier, returnTo: parsed.data.returnTo }),
        ).toString('base64url');
        const url = await client.authorize(handle, { scope: 'atproto', state });
        return Response.redirect(url.toString(), 303);
    } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (/resolve identity|resolve handle/i.test(message)) {
            return responderRedirect(returnTo, { atproto_error: 'handle_not_found' });
        }
        logger.error({ err: error, handle }, '[AT Proto] authorize-responder failed');
        return responderRedirect(returnTo, { atproto_error: 'authorize_failed' });
    }
}
