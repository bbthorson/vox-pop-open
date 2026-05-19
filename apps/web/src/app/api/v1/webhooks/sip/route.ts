import { NextRequest } from 'next/server';
import { proxyToTelephonyAsSystem } from '@/lib/api/telephony-proxy';

/**
 * Thin proxy of Twilio's SIP webhook to apps/telephony with system-auth.
 *
 * Twilio still calls this apps/web URL during PR-E3 — PR-E4 retires
 * the proxy and points Twilio directly at apps/telephony. The body
 * (Twilio's `application/x-www-form-urlencoded` payload) is forwarded
 * verbatim.
 *
 * Twilio signature verification is intentionally NOT performed here —
 * status quo carried over from the pre-PR-E3 routes, which never had
 * it. Follow-up: add signature verification as a defense-in-depth pass.
 */

export async function POST(req: NextRequest) {
    return proxyToTelephonyAsSystem(req, '/webhooks/sip');
}
