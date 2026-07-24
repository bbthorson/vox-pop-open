import twilio from 'twilio';
import { logger } from './logger.js';
import { getTelephonyBaseUrl } from './config.js';

const accountSid = process.env.TWILIO_ACCOUNT_SID;
const authToken = process.env.TWILIO_AUTH_TOKEN;

function getTwilioClient() {
    if (!accountSid || !authToken) {
        throw new Error('Twilio credentials not configured');
    }
    return twilio(accountSid, authToken);
}

/**
 * Provision a dedicated Twilio phone number for a paid-tier user.
 * Configures the voice webhook to point at our SIP webhook endpoint.
 *
 * In PR-E3 the webhook URL still lives on apps/web (which proxies to
 * apps/telephony with system-auth). PR-E4 flips Twilio to call
 * apps/telephony directly; at that point the WEB_BASE_URL here becomes
 * a TELEPHONY_BASE_URL.
 */
export async function provisionDedicatedNumber(uid: string): Promise<{ phoneNumber: string; sid: string }> {
    const client = getTwilioClient();

    // Search for an available local US number
    const available = await client.availablePhoneNumbers('US')
        .local
        .list({ limit: 1, voiceEnabled: true });

    if (available.length === 0) {
        throw new Error('No Twilio numbers available for provisioning');
    }

    const webhookBase = `${getTelephonyBaseUrl()}/webhooks/sip`;

    // Purchase the number and configure webhook
    const purchased = await client.incomingPhoneNumbers.create({
        phoneNumber: available[0].phoneNumber,
        voiceUrl: webhookBase,
        voiceMethod: 'POST',
        friendlyName: `VoxPop ${uid}`,
    });

    logger.info({ phoneNumber: purchased.phoneNumber, sid: purchased.sid, uid }, '[Twilio] Provisioned number');

    return {
        phoneNumber: purchased.phoneNumber,
        sid: purchased.sid,
    };
}

/**
 * Release a dedicated Twilio phone number.
 */
export async function releaseDedicatedNumber(sid: string): Promise<void> {
    const client = getTwilioClient();
    await client.incomingPhoneNumbers(sid).remove();
    logger.info({ sid }, '[Twilio] Released number');
}

/**
 * Place an outbound verification call to the user's phone.
 * When the call is answered (and forwarded back to us), the verify-callback
 * webhook will confirm the forwarding chain works.
 */
export async function placeVerificationCall(
    userPhoneNumber: string,
    fromNumber: string,
    callbackUrl: string,
): Promise<string> {
    const client = getTwilioClient();

    const call = await client.calls.create({
        to: userPhoneNumber,
        from: fromNumber,
        url: callbackUrl,
        method: 'POST',
    });

    logger.info({ callSid: call.sid, to: userPhoneNumber }, '[Twilio] Placed verification call');
    return call.sid;
}
