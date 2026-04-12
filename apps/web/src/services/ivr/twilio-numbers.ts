import 'server-only';
import twilio from 'twilio';
import logger from '@/lib/logger';
import { APP_CONFIG } from '@/config/app';

const accountSid = process.env.TWILIO_ACCOUNT_SID;
const authToken = process.env.TWILIO_AUTH_TOKEN;

function getTwilioClient() {
    if (!accountSid || !authToken) {
        throw new Error('Twilio credentials not configured');
    }
    return twilio(accountSid, authToken);
}

const WEBHOOK_BASE = `${APP_CONFIG.BASE_URL}/api/v1/webhooks/sip`;

/**
 * Provision a dedicated Twilio phone number for a paid-tier user.
 * Configures the voice webhook to point at our SIP webhook endpoint.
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

    // Purchase the number and configure webhook
    const purchased = await client.incomingPhoneNumbers.create({
        phoneNumber: available[0].phoneNumber,
        voiceUrl: WEBHOOK_BASE,
        voiceMethod: 'POST',
        friendlyName: `VoxPop ${uid}`,
    });

    logger.info(`[Twilio] Provisioned ${purchased.phoneNumber} (SID: ${purchased.sid}) for user ${uid}`);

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
    logger.info(`[Twilio] Released number SID: ${sid}`);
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

    logger.info(`[Twilio] Placed verification call ${call.sid} to ${userPhoneNumber}`);
    return call.sid;
}
