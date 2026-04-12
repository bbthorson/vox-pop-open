import twilio from 'twilio';
import { APP_CONFIG } from '@/config/app';
import logger from '@/lib/logger';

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
 */
export async function sendCallerInviteSms(
    callerPhone: string,
    recipientName?: string,
): Promise<void> {
    const client = getTwilioClient();
    if (!client || !fromNumber) return;

    // Don't send to obviously invalid numbers
    if (!callerPhone || callerPhone.length < 10) return;

    const name = recipientName || 'someone';
    const body = `You just left a voice message for ${name} on Vox Pop. ` +
        `Want to manage your own voicemail with Vox Pop? ${APP_CONFIG.BASE_URL}/invite`;

    try {
        await client.messages.create({
            body,
            from: fromNumber,
            to: callerPhone,
        });
        logger.info(`[IVR SMS] Invite sent to ${callerPhone}`);
    } catch (error) {
        logger.error('[IVR SMS] Failed to send invite:', error);
    }
}
