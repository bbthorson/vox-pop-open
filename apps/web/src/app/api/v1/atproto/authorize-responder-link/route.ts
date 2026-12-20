import { NextRequest } from 'next/server';
import { z } from 'zod';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import logger from '@vox-pop/bff-client/logger';
import { canonicalRequest, getAtprotoAuth } from '@/lib/atproto/auth';
import {
    consumeResponderLinkTicket,
    isResponderReturnPath,
    responderRedirect,
} from '@/lib/atproto/responder-handoff';

export const dynamic = 'force-dynamic';

const FormSchema = z.object({
    handle: z.string().trim().min(3).max(256),
    ticket: z.string().min(16).max(256),
    returnTo: z.string().refine(isResponderReturnPath),
});

/**
 * POST /api/v1/atproto/authorize-responder-link
 *
 * Starts the `link-responder` AT Protocol OAuth ceremony so a phone-verified
 * replier can attach their own AT Protocol DID to their existing account from
 * the thank-you screen (`specs/future/replier-atproto-identity.md` § 3.1).
 */
export async function POST(req: NextRequest) {
    let form: FormData;
    try {
        form = await req.formData();
    } catch {
        return responderRedirect(undefined, { atproto_link_error: 'invalid_request' });
    }

    const parsed = FormSchema.safeParse({
        handle: form.get('handle'),
        ticket: form.get('ticket'),
        returnTo: form.get('returnTo'),
    });
    const returnTo = form.get('returnTo');
    if (!parsed.success) {
        return responderRedirect(returnTo, { atproto_link_error: 'invalid_request' });
    }

    const limited = await rateLimit(req, RATE_LIMITS.auth);
    if (limited) {
        return responderRedirect(returnTo, { atproto_link_error: 'rate_limited' });
    }

    const consumed = await consumeResponderLinkTicket(parsed.data.ticket);
    if (!consumed.ok) {
        return responderRedirect(returnTo, { atproto_link_error: 'session_expired' });
    }

    const result = await getAtprotoAuth().authorize(canonicalRequest(req), {
        handle: parsed.data.handle,
        bindToBrowser: false,
        context: {
            mode: 'link-responder',
            uid: consumed.uid,
            returnTo: parsed.data.returnTo,
        },
    });
    if (result.ok) return Response.redirect(result.url, 303);
    if (result.error === 'handle_not_found' || result.error === 'invalid_handle') {
        return responderRedirect(returnTo, { atproto_link_error: 'handle_not_found' });
    }
    logger.error(
        { err: result.cause, error: result.error, handle: parsed.data.handle },
        '[AT Proto] authorize-responder-link failed',
    );
    return responderRedirect(returnTo, { atproto_link_error: 'authorize_failed' });
}
