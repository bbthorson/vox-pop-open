import { Hono } from 'hono';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { ivrService } from '../../../lib/ivr-service.js';
import { serializeIvrResponse } from '../../../lib/adapters/index.js';
import { getForwardingConfig, updateVerificationStatus } from '../../../lib/forwarding.js';
import type { IvrResponse, IncomingCallContext, DigitInputContext, RecordingCompleteContext } from '../../../lib/types.js';
import { logger } from '../../../lib/logger.js';

/**
 * SIP webhook routes mounted at `/webhooks/sip/*`. All require
 * system-auth — Twilio's actual webhook URL is on apps/web (which
 * verifies the Twilio signature and proxies here with system-auth).
 * PR-E4 retires the apps/web proxy and points Twilio directly at
 * these telephony URLs; the system-auth gate stays in place for any
 * other internal callers.
 *
 *   POST /              — incoming call: greeting + menu + record
 *   POST /handle-input  — caller pressed a digit
 *   POST /record        — recording complete; create reply, SMS invite
 *   POST /verify-callback — outbound verification call answered
 */

const app = new Hono();

function twiml(body: IvrResponse, headers?: Record<string, string>): Response {
    return new Response(serializeIvrResponse(body), {
        headers: { 'content-type': 'text/xml', ...(headers ?? {}) },
    });
}

async function parseTwilioForm(req: Request): Promise<URLSearchParams> {
    const text = await req.text();
    return new URLSearchParams(text);
}

app.post('/', requireSystemAuth(), async (c) => {
    const params = await parseTwilioForm(c.req.raw);
    const ctx: IncomingCallContext = {
        toAddress: params.get('To') ?? '',
        forwardedFrom: params.get('ForwardedFrom') ?? undefined,
        calledNumber: params.get('Called') ?? undefined,
        callerPhoneNumber: params.get('From') ?? undefined,
    };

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

app.post('/handle-input', requireSystemAuth(), async (c) => {
    const params = await parseTwilioForm(c.req.raw);
    const ctx: DigitInputContext = {
        userId: c.req.query('userId') ?? '',
        digits: params.get('Digits') ?? '',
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

app.post('/record', requireSystemAuth(), async (c) => {
    const params = await parseTwilioForm(c.req.raw);
    const ctx: RecordingCompleteContext = {
        // Set by `recordAction` on the TwiML we returned earlier in the call —
        // the Antiphony post id of the prompt this voicemail answers, plus its
        // owner (for the SMS invite).
        promptPostId: c.req.query('promptPostId') ?? '',
        promptOwnerUid: c.req.query('ownerUid') ?? undefined,
        recordingUrl: params.get('RecordingUrl') ?? '',
        recordingSid: params.get('RecordingSid') ?? undefined,
        callerAddress: params.get('From') ?? '',
        callerPhoneNumber: params.get('From') ?? undefined,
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

app.post('/verify-callback', requireSystemAuth(), async (c) => {
    const uid = c.req.query('uid');
    if (!uid) {
        return twiml([
            { type: 'say', text: 'Verification error. Missing user reference.' },
            { type: 'hangup' },
        ]);
    }

    try {
        const params = await parseTwilioForm(c.req.raw);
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
        if (config.tier === 'paid' && called && called === config.voxpopNumber) {
            verified = true;
        } else if (config.tier === 'free' && forwardedFrom && forwardedFrom === config.phoneNumber) {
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
