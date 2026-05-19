import { NextRequest } from 'next/server';
import { proxyToTelephonyAsSystem } from '@/lib/api/telephony-proxy';

/**
 * Thin proxy of Twilio's "gather" callback to apps/telephony with
 * system-auth. See the parent route.ts for the signature-verification
 * gap note.
 */

export async function POST(req: NextRequest) {
    return proxyToTelephonyAsSystem(req, '/webhooks/sip/handle-input');
}
