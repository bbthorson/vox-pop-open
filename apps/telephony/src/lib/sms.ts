import twilio from 'twilio';
import { logger } from './logger.js';
import { getWebBaseUrl } from './config.js';
import { isAllowedDestination } from './geo-permissions.js';
import { maskPhoneNumber } from 'shared/utils/phone-mask';

const accountSid = process.env.TWILIO_ACCOUNT_SID;
const authToken = process.env.TWILIO_AUTH_TOKEN;
const fromNumber = process.env.TWILIO_PHONE_NUMBER;

function getTwilioClient() {
    if (!accountSid || !authToken) {
        logger.warn('[IVR SMS] Twilio credentials not configured — skipping SMS');
        return null;
    }
    return twilio(accountSid, authToken);
}

/**
 * Send VoxPop invite SMS to a caller after they leave a voicemail.
 * Fire-and-forget — failures are logged but don't affect the call flow.
 *
 * **The caller decides when this is called, so the caller decides how often.**
 * Two guards below and one at the call site: the destination allowlist here,
 * the invalid-number check, and — in `handleRecordingComplete` — the rule that
 * an invite goes out only the first time we see a number. Before that rule,
 * every voicemail from an unregistered caller sent another SMS: a repeat caller
 * was billed-for spam, and a dialer looping the IVR was a way to burn our SMS
 * spend and harass a number of its choosing.
 */
export async function sendCallerInviteSms(
    callerPhone: string,
    recipientName?: string,
): Promise<void> {
    const client = getTwilioClient();
    if (!client || !fromNumber) return;

    // Don't send to obviously invalid numbers
    if (!callerPhone || callerPhone.length < 10) return;

    // Destination allowlist. An invite SMS goes to whoever just called in, so
    // the destination is chosen by the caller — the same international
    // revenue-share exposure the verification call has, reached by dialling in
    // rather than by filling in a form. See `lib/geo-permissions.ts`.
    if (!isAllowedDestination(callerPhone)) {
        // Masked: the caller is a member of the public, not an account holder,
        // and their number has no business in a log aggregator.
        logger.warn(
            { callerPhone: maskPhoneNumber(callerPhone) },
            '[IVR SMS] Skipping invite to a destination outside the allowed calling codes',
        );
        return;
    }

    const name = recipientName || 'someone';
    const body = `You just left a voice message for ${name} on Vox Pop. ` +
        `Want to manage your own voicemail with Vox Pop? ${getWebBaseUrl()}/invite`;

    try {
        await client.messages.create({
            body,
            from: fromNumber,
            to: callerPhone,
        });
        logger.info({ callerPhone: maskPhoneNumber(callerPhone) }, '[IVR SMS] Invite sent');
    } catch (error) {
        logger.error({ err: error }, '[IVR SMS] Failed to send invite');
    }
}
