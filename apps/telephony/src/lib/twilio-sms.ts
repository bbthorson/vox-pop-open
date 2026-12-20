import { isAllowedDestination } from './geo-permissions.js';
import { logger } from './logger.js';

/**
 * Send one transactional SMS via Twilio's REST API
 * (`specs/future/atproto-first-replies.md` § 3.4).
 *
 * Best-effort and never throws: a failed confirmation text must never break
 * voicemail delivery.
 */
export async function sendTransactionalSms(to: string, body: string): Promise<boolean> {
    if (!isAllowedDestination(to)) {
        logger.info({ countryPrefix: to.slice(0, 4) }, '[sms] skipped disallowed destination');
        return false;
    }

    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const from = process.env.TWILIO_PHONE_NUMBER;
    if (!accountSid || !authToken || !from) {
        logger.warn('[sms] Twilio credentials or phone number missing; skipping SMS');
        return false;
    }

    const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
    const auth = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
    const params = new URLSearchParams({ To: to, From: from, Body: body });

    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: {
                authorization: `Basic ${auth}`,
                'content-type': 'application/x-www-form-urlencoded',
            },
            body: params.toString(),
            signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
            logger.warn({ status: res.status }, '[sms] Twilio Messages API returned non-OK');
            return false;
        }
        return true;
    } catch (err) {
        logger.warn({ err }, '[sms] failed to send transactional SMS');
        return false;
    }
}
