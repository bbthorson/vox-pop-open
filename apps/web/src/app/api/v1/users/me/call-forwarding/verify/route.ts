import { NextRequest } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { proxyToTelephonyAsUser } from '@/lib/api/telephony-proxy';

/**
 * Thin proxy to apps/telephony POST /users/me/call-forwarding/verify.
 *
 * The uid is needed in the upstream request body for building the
 * verify-callback URL (Twilio echoes it back). apps/web injects the
 * verified uid before forwarding — apps/telephony can't decode the
 * bearer itself.
 */

export const POST = protectedRoute(async (req: NextRequest, { uid }) => {
    const enrichedReq = new NextRequest(req.url, {
        method: 'POST',
        headers: { ...Object.fromEntries(req.headers), 'content-type': 'application/json' },
        body: JSON.stringify({ uid }),
    });
    return proxyToTelephonyAsUser(enrichedReq, '/users/me/call-forwarding/verify');
}, { rateLimit: RATE_LIMITS.auth });
