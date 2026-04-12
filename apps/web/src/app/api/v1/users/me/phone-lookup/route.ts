import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { lookupLineType } from '@/services/ivr';

/**
 * GET /api/v1/users/me/phone-lookup?phone=+1234567890
 *
 * Returns line type and carrier info for the given phone number.
 * Used during forwarding setup to determine if USSD automation is possible
 * and which carrier-specific codes to show.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const GET = protectedRoute(async (req: NextRequest, { uid }) => {
    const phone = req.nextUrl.searchParams.get('phone');
    if (!phone || !/^\+?\d{10,15}$/.test(phone)) {
        return NextResponse.json({ status: 'error', message: 'Invalid or missing phone parameter' }, { status: 400 });
    }

    const result = await lookupLineType(phone);

    return NextResponse.json({ success: true, data: result });
}, { rateLimit: RATE_LIMITS.write });
