import twilio from 'twilio';
import { maskPhoneNumber } from 'shared/utils/phone-mask';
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

/** The `friendlyName` `provisionDedicatedNumber` stamps on a purchased number. */
export function dedicatedNumberFriendlyName(uid: string): string {
    return `VoxPop ${uid}`;
}

/**
 * Release a dedicated Twilio phone number — but only if Twilio agrees it is
 * this user's.
 *
 * The SID arrives from the stored connector config, and until the routing
 * settings became connector-owned that config was user-writable: a signed-in
 * user could put another user's `twilioNumberSid` in their own settings and
 * then call `DELETE /users/me/call-forwarding` to release a number they do not
 * own — taking down someone else's inbound line and forfeiting the number to
 * the pool.
 *
 * The write path is closed now, but this check is what makes the release safe
 * regardless of how the SID got there, which matters for any SID already
 * stored. Twilio's own `friendlyName` is the authority: `provisionDedicatedNumber`
 * stamps `VoxPop <uid>` at purchase, so the number itself records who it was
 * bought for, and nothing in Vox Pop can rewrite that record.
 *
 * Refuses rather than warning. A release is irreversible — the number goes back
 * to Twilio's pool and cannot be reclaimed — so the failure mode of being
 * wrong in each direction is not symmetric.
 */
export async function releaseDedicatedNumber(sid: string, uid: string): Promise<void> {
    const client = getTwilioClient();

    const number = await client.incomingPhoneNumbers(sid).fetch();
    const expected = dedicatedNumberFriendlyName(uid);
    if (number.friendlyName !== expected) {
        logger.error(
            { sid, uid, friendlyName: number.friendlyName },
            '[Twilio] Refusing to release a number that is not this user\'s',
        );
        throw new Error('That number does not belong to this account');
    }

    await client.incomingPhoneNumbers(sid).remove();
    logger.info({ sid, uid }, '[Twilio] Released number');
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

    logger.info({ callSid: call.sid, to: maskPhoneNumber(userPhoneNumber) }, '[Twilio] Placed verification call');
    return call.sid;
}
