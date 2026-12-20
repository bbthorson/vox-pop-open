import { randomBytes } from 'node:crypto';
import { OpenAPIHono, z } from '@hono/zod-openapi';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';
import {
    AccountUnavailableError,
    issueSession,
} from '../../../lib/identity/issue-session.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import {
    consumeResponderHandoff,
    loadUserProfile,
    writeOAuthState,
} from '../../../lib/ports/bindings.js';
import { VerifyOtpDataSchema } from './auth-otp.js';

/**
 * `POST /api/v1/auth/atproto/responder` — the AT Protocol door for repliers.
 *
 * The SMS code's sibling on the capture surface (apps/public), decided
 * 2026-11-01 (`specs/organizations.md` § 5, "Reply spaces"). A replier proves
 * who they are with their AT Protocol account instead of a phone number, and
 * gets the same thing `/auth/otp/verify` gives: a 12-hour **responder** session
 * with no refresh token.
 *
 * ## The flow, and where this sits in it
 *
 * 1. apps/public stages the recording (`/audio/upload-pending`), generates a
 *    verifier into `sessionStorage`, and form-POSTs `{handle, verifier,
 *    returnTo}` to apps/web's `/api/v1/atproto/authorize-responder`. A top-level
 *    form POST, not `fetch`: no CORS, and the verifier never sits in a URL.
 * 2. apps/web runs the OAuth ceremony with its own client — the one PDSes know.
 *    Its callback finds or creates the user for the DID
 *    (`/system/atproto/signin`), parks the uid here under a one-time code
 *    (`/system/atproto-handoff/responder/:code`), and redirects to the prompt
 *    page with the code in the fragment.
 * 3. apps/public redeems the code **here**, with its verifier.
 *
 * The code parks a uid, not a session (migration 0017). This route mints, the
 * same way `/auth/otp/verify` does, so the two doors cannot drift on what a
 * responder session is.
 *
 * ## What the DID does on the reply
 *
 * Nothing new is needed: `createReplyOrchestrated` stamps `authorDid` from the
 * uid's linked DID (`lib/acting-identity.ts`), and this uid's DID was linked by
 * the sign-in in step 2. The reply is still kept by the prompt's authority —
 * the replier is answering a publisher, not posting to their own repo.
 *
 * The session itself carries no `did` claim: responders never get one
 * (`system-auth-mint.ts`), so this door can never satisfy an admin gate.
 *
 * Unauthenticated by design, like `/auth/otp/verify`: the code and the verifier
 * are the authentication. A wrong verifier, a used code and an expired one are
 * one 400, so the route is no oracle for which codes are live.
 */

const ExchangeBodySchema = z.object({
    code: z.string().min(1).max(256).openapi({
        description: 'The one-time code from the `#atproto_code=` fragment of the return URL.',
    }),
    verifier: z.string().min(32).max(512).openapi({
        description: 'The secret this browser generated before starting the sign-in.',
    }),
});

export const authAtprotoResponderRouter = new OpenAPIHono({
    defaultHook: envelopeValidationHook,
});

authAtprotoResponderRouter.openapi(
    createAppRoute({
        method: 'post',
        path: '/',
        operationId: 'exchangeAtprotoResponderCode',
        summary: 'Redeem an AT Protocol sign-in code for a responder session',
        description:
            'The AT Protocol alternative to the phone OTP for repliers. Redeems the one-time code the sign-in returned, once, and returns the same responder session `/auth/otp/verify` does.',
        tags: ['Auth'],
        security: [],
        middleware: [rateLimit(RATE_LIMITS.auth)],
        request: {
            body: {
                content: {
                    'application/json': {
                        schema: ExchangeBodySchema,
                    },
                },
            },
        },
        responses: {
            200: jsonResponse(VerifyOtpDataSchema, 'Signed in'),
            400: errorResponse('Invalid or expired code'),
            403: errorResponse('The account has been disabled'),
        },
    }),
    async (c) => {
        const { code, verifier } = c.req.valid('json');

        const entry = await consumeResponderHandoff(code, verifier);
        if (!entry) {
            return c.json(
                errorEnvelope(c, 'Invalid or expired sign-in code', { code: 'INVALID_ATPROTO_CODE' }),
                400,
            );
        }
        const { uid } = entry;

        let session;
        try {
            session = await issueSession(uid, 'responder');
        } catch (err) {
            if (!(err instanceof AccountUnavailableError)) throw err;
            return c.json(errorEnvelope(c, err.message, { code: err.code }), 403);
        }

        const profile = await loadUserProfile(uid);
        logger.info({ uid, hasDid: !!profile?.bluesky?.did }, '[auth-atproto-responder] responder signed in');

        return c.json(
            {
                success: true as const,
                data: {
                    accessToken: session.accessToken,
                    accessExpiresAt: session.accessExpiresAt.toISOString(),
                    user: {
                        id: uid,
                        // This door asks for no phone, by decision: the DID is
                        // the replier's identity. Null unless the account linked
                        // one some other way.
                        phoneNumber: profile?.phoneNumber ?? null,
                        displayName: profile?.displayName || null,
                        handle: profile?.handle || null,
                        ...(profile?.bluesky ? { bluesky: profile.bluesky } : {}),
                        avatarUrl: profile?.avatarUrl || null,
                        unreadReplyCount: 0,
                        newReplierCount: 0,
                    },
                },
            },
            200,
        );
    },
);

const RESPONDER_LINK_TICKET_TTL_SECONDS = 300;
const RESPONDER_LINK_KEY_PREFIX = 'responder-link:';

const LinkTicketDataSchema = z.object({
    ticket: z.string().openapi({
        description: 'Single-use ticket passed to apps/web authorize-responder-link.',
    }),
});

authAtprotoResponderRouter.openapi(
    createAppRoute({
        method: 'post',
        path: '/link-ticket',
        operationId: 'createAtprotoResponderLinkTicket',
        summary: 'Mint a single-use ticket to link an AT Protocol account to the signed-in replier',
        description:
            'Called from the thank-you screen after a phone-verified reply (`specs/future/replier-atproto-identity.md` § 3.1). ' +
            'The ticket binds the OAuth `link-responder` ceremony to this session UID without exposing a session token in a form POST.',
        tags: ['Auth'],
        middleware: [requireAuth({ audiences: ['responder', 'creator'] }), rateLimit(RATE_LIMITS.auth)],
        responses: {
            200: jsonResponse(LinkTicketDataSchema, 'Ticket minted'),
            401: errorResponse('Not authenticated'),
        },
    }),
    async (c) => {
        const uid = c.get('viewerUid')!;
        const ticket = randomBytes(32).toString('base64url');
        await writeOAuthState(
            `${RESPONDER_LINK_KEY_PREFIX}${ticket}`,
            { uid },
            RESPONDER_LINK_TICKET_TTL_SECONDS,
        );
        return c.json({ success: true as const, data: { ticket } }, 200);
    },
);
