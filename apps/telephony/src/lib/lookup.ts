import twilio from 'twilio';
import { logger } from './logger.js';

const accountSid = process.env.TWILIO_ACCOUNT_SID;
const authToken = process.env.TWILIO_AUTH_TOKEN;

function getTwilioClient() {
    if (!accountSid || !authToken) {
        return null;
    }
    return twilio(accountSid, authToken);
}

interface LineTypeResult {
    lineType: string | null; // 'mobile' | 'landline' | 'fixedVoip' | 'nonFixedVoip' | 'tollFree' etc
    carrier: string | null;
    mobileCountryCode: string | null;
    mobileNetworkCode: string | null;
}

/**
 * Look up line type for a phone number using Twilio Lookup v2.
 * Helps determine setup flow: mobile → USSD automation, landline/VoIP → manual instructions.
 */
export async function lookupLineType(phoneNumber: string): Promise<LineTypeResult> {
    const client = getTwilioClient();
    if (!client) return { lineType: null, carrier: null, mobileCountryCode: null, mobileNetworkCode: null };

    try {
        const result = await client.lookups.v2
            .phoneNumbers(phoneNumber)
            .fetch({ fields: 'line_type_intelligence' });

        const lti = result.lineTypeIntelligence as Record<string, string> | null;
        return {
            lineType: lti?.type || null,
            carrier: lti?.carrier_name || null,
            mobileCountryCode: lti?.mobile_country_code || null,
            mobileNetworkCode: lti?.mobile_network_code || null,
        };
    } catch (error) {
        logger.error({ err: error }, '[Lookup] Line type lookup failed');
        return { lineType: null, carrier: null, mobileCountryCode: null, mobileNetworkCode: null };
    }
}
