import { Hono } from 'hono';
import { requireTwilioSignature } from '../../../middleware/twilio-signature.js';
import { rateLimit, TELEPHONY_RATE_LIMITS, type RateLimitContext } from '../../../middleware/rate-limit.js';
import { ivrService } from '../../../lib/ivr-service.js';
import { serializeIvrResponse } from '../../../lib/adapters/index.js';
import { getForwardingConfig, updateVerificationStatus } from '../../../lib/forwarding.js';
import {
    trustLevelFromStirVerstat,
    type IvrResponse,
    type IncomingCallContext,
    type DigitInputContext,
    type RecordingCompleteContext,
} from '../../../lib/types.js';
import { logger } from '../../../lib/logger.js';
import { deferFor } from '../../../lib/after-response.js';
import { apiRequest } from '../../../lib/api-client.js';

/**
 * SIP webhook routes mounted at `/webhooks/sip/*`. Twilio calls these
 * directly (PR-E4) and authenticates by signing each request; the
 * `requireTwilioSignature` middleware verifies `X-Twilio-Signature` and
 * hands the parsed form to the handler on `c.var.twilioForm` (it has already
 * consumed the body, so handlers must not re-read `c.req.raw`).
 *
 *   POST /              — incoming call: greeting + menu + record
 *   POST /handle-input  — caller pressed a digit
 *   POST /record        — recording complete; create reply, verification SMS
 *   POST /verify-callback — outbound verification call answered
 */

const app = new Hono();

/**
 * Key the recording webhook by the calling number.
 *
 * Twilio's signature proves the request came from Twilio, not that the call
 * behind it is reasonable: a dialer looping the IVR produces perfectly signed
 * webhooks, each of which writes a reply post and may send an SMS. Keying on
 * `From` bounds one caller without bounding the platform.
 *
 * A withheld number has nothing to key on. It is not put in a shared bucket —
 * that would let one anonymous dialer exhaust every anonymous caller's
 * allowance, which is worse than not limiting it — so it falls through.
 * `ANONYMOUS_CALLER_UID` already collapses those into one author.
 */
const byCallingNumber = (c: RateLimitContext): string | null =>
    c.get('twilioForm')?.get('From') || null;

function twiml(body: IvrResponse, headers?: Record<string, string>): Response {
    return new Response(serializeIvrResponse(body), {
        headers: { 'content-type': 'text/xml', ...headers },
    });
}

function escapeXml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function smsTwiml(message?: string): Response {
    const body = message
        ? `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escapeXml(message)}</Message></Response>`
        : `<?xml version="1.0" encoding="UTF-8"?><Response/>`;
    return new Response(body, { headers: { 'content-type': 'text/xml' } });
}

app.post('/', requireTwilioSignature(), async (c) => {
    const params = c.get('twilioForm');
    const stirVerstat = params.get('StirVerstat') ?? undefined;
    const toAddress = params.get('To') ?? '';
    const forwardedFrom = params.get('ForwardedFrom') ?? undefined;
    const ctx: IncomingCallContext = {
        toAddress,
        forwardedFrom,
        calledNumber: params.get('Called') ?? undefined,
        callerPhoneNumber: params.get('From') ?? undefined,
        stirVerstat,
        defer: deferFor(c),
    };

    // Phase 1 of `specs/future/atproto-first-replies.md`: measure how often
    // STIR/SHAKEN arrives across forwarded, dedicated, and SIP calls.
    logger.info(
        {
            requestId: c.get('requestId'),
            stirVerstat: stirVerstat ?? null,
            trustLevel: trustLevelFromStirVerstat(stirVerstat),
            hasForwardedFrom: Boolean(forwardedFrom),
            isSip: toAddress.startsWith('sip:') || toAddress.startsWith('sips:'),
        },
        '[webhooks-sip] incoming call attestation',
    );

    try {
        const response = await ivrService.handleIncomingCall(ctx);
        return twiml(response);
    } catch (err) {
        logger.error({ err, requestId: c.get('requestId') }, '[webhooks-sip] handleIncomingCall failed');
        return twiml([
            { type: 'say', text: 'An error occurred. Please try again later.' },
            { type: 'hangup' },
        ]);
    }
});

app.post('/handle-input', requireTwilioSignature(), async (c) => {
    const params = c.get('twilioForm');
    const ctx: DigitInputContext = {
        userId: c.req.query('userId') ?? '',
        digits: params.get('Digits') ?? '',
        stirVerstat: params.get('StirVerstat') ?? c.req.query('stirVerstat') ?? undefined,
        defer: deferFor(c),
    };

    try {
        const response = await ivrService.handleDigitInput(ctx);
        return twiml(response);
    } catch (err) {
        logger.error({ err, requestId: c.get('requestId') }, '[webhooks-sip] handleDigitInput failed');
        return twiml([
            { type: 'say', text: 'An error occurred.' },
            { type: 'hangup' },
        ]);
    }
});

app.post('/record', requireTwilioSignature(), rateLimit(TELEPHONY_RATE_LIMITS.caller, byCallingNumber), async (c) => {
    const params = c.get('twilioForm');
    const stirVerstat = params.get('StirVerstat') ?? c.req.query('stirVerstat') ?? undefined;
    const ctx: RecordingCompleteContext = {
        // Set by `recordAction` on the TwiML we returned earlier in the call —
        // the Antiphony post id of the prompt this voicemail answers, plus its
        // owner (for the verification SMS).
        promptPostId: c.req.query('promptPostId') ?? '',
        promptOwnerUid: c.req.query('ownerUid') ?? undefined,
        recordingUrl: params.get('RecordingUrl') ?? '',
        recordingSid: params.get('RecordingSid') ?? undefined,
        callerAddress: params.get('From') ?? '',
        callerPhoneNumber: params.get('From') ?? undefined,
        stirVerstat,
        defer: deferFor(c),
    };

    try {
        const response = await ivrService.handleRecordingComplete(ctx);
        return twiml(response);
    } catch (err) {
        logger.error({ err, requestId: c.get('requestId') }, '[webhooks-sip] handleRecordingComplete failed');
        return twiml([
            { type: 'say', text: 'An error occurred saving your message.' },
            { type: 'hangup' },
        ]);
    }
});

/** Inbound SMS webhook for caller-ID confirmation (YES) and TCPA opt-out (STOP/START). */
export const webhooksSmsRoute = new Hono();

webhooksSmsRoute.post('/', requireTwilioSignature(), async (c) => {
    const params = c.get('twilioForm');
    const from = params.get('From') ?? '';
    const body = params.get('Body') ?? '';
    if (!from) return smsTwiml();

    try {
        const res = await apiRequest<{ success: true; data: { action: 'opted_out' | 'opted_in' | 'verified' | 'ignored' } }>(
            '/api/v1/system/caller-verification/sms-reply',
            {
                method: 'POST',
                auth: { mode: 'system' },
                body: { phoneNumber: from, body },
            },
        );
        switch (res.data.action) {
            case 'opted_out':
                return smsTwiml('You have opted out of Vox Pop confirmation texts. Reply START to opt back in.');
            case 'opted_in':
                return smsTwiml('You are opted back in to Vox Pop confirmation texts. Reply STOP to opt out.');
            case 'verified':
                return smsTwiml('Thanks — your voice message is confirmed under your number.');
            default:
                return smsTwiml();
        }
    } catch (err) {
        logger.warn({ err, requestId: c.get('requestId') }, '[webhooks-sms] failed to handle inbound SMS');
        return smsTwiml();
    }
});

app.post('/verify-callback', requireTwilioSignature(), async (c) => {
    const uid = c.req.query('uid');
    if (!uid) {
        return twiml([
            { type: 'say', text: 'Verification error. Missing user reference.' },
            { type: 'hangup' },
        ]);
    }

    try {
        const params = c.get('twilioForm');
        const forwardedFrom = params.get('ForwardedFrom');
        const called = params.get('Called');

        const config = await getForwardingConfig({ mode: 'system', uid });
        if (!config) {
            return twiml([
                { type: 'say', text: 'No forwarding configuration found.' },
                { type: 'hangup' },
            ]);
        }

        let verified = false;
        if (config.numberKind === 'dedicated' && called && called === config.voxpopNumber) {
            verified = true;
        } else if (config.numberKind === 'shared' && forwardedFrom && forwardedFrom === config.phoneNumber) {
            verified = true;
        }

        if (verified) {
            await updateVerificationStatus(uid, 'verified');
            return twiml([
                { type: 'say', text: 'Your VoxPop call forwarding is now verified and active. Goodbye.' },
                { type: 'hangup' },
            ]);
        }

        await updateVerificationStatus(
            uid,
            'failed',
            'Call forwarding header not detected. Your carrier may not support the ForwardedFrom header.',
        );
        return twiml([
            { type: 'say', text: 'We could not verify call forwarding from your carrier. Please check your settings or consider upgrading to a dedicated number. Goodbye.' },
            { type: 'hangup' },
        ]);
    } catch (err) {
        logger.error({ err, requestId: c.get('requestId'), uid }, '[webhooks-sip] verify-callback failed');
        return twiml([
            { type: 'say', text: 'An error occurred during verification.' },
            { type: 'hangup' },
        ]);
    }
});

export { app as webhooksSipRoute };
