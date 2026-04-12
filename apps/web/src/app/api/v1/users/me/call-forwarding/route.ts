import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import {
    getForwardingConfig,
    setupForwarding,
    removeForwarding,
} from '@/services/ivr';

/**
 * GET /api/v1/users/me/call-forwarding
 * Returns the current call forwarding config for the authenticated user.
 */
export const GET = protectedRoute(async (_req: NextRequest, { uid }) => {
    const config = await getForwardingConfig(uid);
    if (!config) {
        return NextResponse.json({ status: 'error', message: 'No forwarding configured' }, { status: 404 });
    }
    return NextResponse.json({ success: true, data: config });
}, { rateLimit: RATE_LIMITS.read });

const SetupSchema = z.object({
    phoneNumber: z.string().regex(/^\+?\d{10,15}$/, 'Invalid phone number'),
    tier: z.enum(['free', 'paid']),
});

/**
 * POST /api/v1/users/me/call-forwarding
 * Set up call forwarding. Returns config + carrier-specific instructions.
 */
export const POST = protectedRoute(async (req: NextRequest, { uid }) => {
    const body = await req.json();
    const parsed = SetupSchema.safeParse(body);

    if (!parsed.success) {
        return NextResponse.json(
            { status: 'error', message: parsed.error.issues[0]?.message || 'Invalid input' },
            { status: 400 },
        );
    }

    // Check for existing config
    const existing = await getForwardingConfig(uid);
    if (existing) {
        return NextResponse.json(
            { status: 'error', message: 'Forwarding already configured. Delete existing config first.' },
            { status: 409 },
        );
    }

    const result = await setupForwarding(uid, parsed.data.phoneNumber, parsed.data.tier);

    return NextResponse.json({ success: true, data: result });
}, { rateLimit: RATE_LIMITS.write });

/**
 * DELETE /api/v1/users/me/call-forwarding
 * Remove call forwarding config and release any dedicated number.
 */
export const DELETE = protectedRoute(async (_req: NextRequest, { uid }) => {
    await removeForwarding(uid);
    return new NextResponse(null, { status: 204 });
}, { rateLimit: RATE_LIMITS.write });
