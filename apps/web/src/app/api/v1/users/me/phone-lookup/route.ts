import { NextRequest } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { proxyToTelephonyAsUser } from '@/lib/api/telephony-proxy';

/**
 * Thin proxy to apps/telephony GET /users/me/phone-lookup. apps/web
 * verifies + rate-limits, then forwards the request (with query string)
 * to telephony, which calls Twilio Lookup v2.
 */

export const GET = protectedRoute(async (req: NextRequest) => {
    return proxyToTelephonyAsUser(req, '/users/me/phone-lookup');
}, { rateLimit: RATE_LIMITS.read });
