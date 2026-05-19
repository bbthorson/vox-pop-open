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

export interface CallerNameResult {
    callerName: string | null;
    callerType: string | null; // 'CONSUMER' | 'BUSINESS'
}

export interface LineTypeResult {
    lineType: string | null; // 'mobile' | 'landline' | 'fixedVoip' | 'nonFixedVoip' | 'tollFree' etc
    carrier: string | null;
    mobileCountryCode: string | null;
    mobileNetworkCode: string | null;
}

/**
 * Look up caller name for a phone number using Twilio Lookup v2.
 * US numbers only. Returns null fields if lookup fails or isn't available.
 */
export async function lookupCallerName(phoneNumber: string): Promise<CallerNameResult> {
    const client = getTwilioClient();
    if (!client) return { callerName: null, callerType: null };

    try {
        const result = await client.lookups.v2
            .phoneNumbers(phoneNumber)
            .fetch({ fields: 'caller_name' });

        const callerName = result.callerName as Record<string, string> | null;
        return {
            callerName: callerName?.caller_name || null,
            callerType: callerName?.caller_type || null,
        };
    } catch (error) {
        logger.error({ err: error }, '[Lookup] Caller name lookup failed');
        return { callerName: null, callerType: null };
    }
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
