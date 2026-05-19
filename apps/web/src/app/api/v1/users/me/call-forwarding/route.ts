import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { proxyToTelephonyAsUser } from '@/lib/api/telephony-proxy';

/**
 * Thin proxies to apps/telephony for call-forwarding GET / POST / DELETE.
 *
 * apps/web verifies the session cookie via `protectedRoute` (which also
 * applies CSRF + rate limit), then forwards the request to apps/telephony
 * with the user's bearer. apps/telephony does the actual Twilio
 * orchestration + writes to core-api.
 *
 * The POST handler also needs to forward the verified `uid` so
 * apps/telephony can use it as Twilio number metadata during paid-tier
 * provisioning — apps/telephony can't decode the bearer itself
 * (no firebase-admin). The uid is appended to the JSON body server-side
 * before forwarding.
 */

export const GET = protectedRoute(async (req: NextRequest) => {
    return proxyToTelephonyAsUser(req, '/users/me/call-forwarding');
}, { rateLimit: RATE_LIMITS.read });

export const POST = protectedRoute(async (req: NextRequest, { uid }) => {
    // Inject uid into the body so apps/telephony has it for Twilio metadata.
    // Telephony cannot resolve uid from the bearer (no firebase-admin).
    let body: unknown;
    try {
        body = await req.clone().json();
    } catch {
        return NextResponse.json(
            { status: 'error', message: 'Invalid JSON body' },
            { status: 400 },
        );
    }
    const enriched = { ...(body as Record<string, unknown>), uid };

    const enrichedReq = new NextRequest(req.url, {
        method: 'POST',
        headers: req.headers,
        body: JSON.stringify(enriched),
    });
    return proxyToTelephonyAsUser(enrichedReq, '/users/me/call-forwarding');
}, { rateLimit: RATE_LIMITS.write });

export const DELETE = protectedRoute(async (req: NextRequest) => {
    return proxyToTelephonyAsUser(req, '/users/me/call-forwarding');
}, { rateLimit: RATE_LIMITS.write });
