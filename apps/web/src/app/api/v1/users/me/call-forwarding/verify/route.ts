import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import {
    getForwardingConfig,
    updateVerificationStatus,
    placeVerificationCall,
} from '@/services/ivr';
import { APP_CONFIG } from '@/config/app';

const MAX_VERIFICATION_ATTEMPTS = 5;

/**
 * POST /api/v1/users/me/call-forwarding/verify
 * Initiates a verification test call. VoxPop calls the user's phone;
 * when it forwards back, the verify-callback webhook confirms the chain.
 */
export const POST = protectedRoute(async (_req: NextRequest, { uid }) => {
    const config = await getForwardingConfig(uid);

    if (!config) {
        return NextResponse.json(
            { status: 'error', message: 'No forwarding configured' },
            { status: 404 },
        );
    }

    if (config.verificationStatus === 'verified') {
        return NextResponse.json(
            { status: 'error', message: 'Already verified' },
            { status: 409 },
        );
    }

    if (config.verificationAttempts >= MAX_VERIFICATION_ATTEMPTS) {
        return NextResponse.json(
            { status: 'error', message: 'Maximum verification attempts reached. Please delete and re-setup.' },
            { status: 429 },
        );
    }

    // Update status to verifying
    await updateVerificationStatus(uid, 'verifying');

    // Place outbound test call
    const callbackUrl = `${APP_CONFIG.BASE_URL}/api/v1/webhooks/sip/verify-callback?uid=${encodeURIComponent(uid)}`;

    try {
        await placeVerificationCall(
            config.phoneNumber,
            config.voxpopNumber,
            callbackUrl,
        );
    } catch (err) {
        await updateVerificationStatus(uid, 'failed', 'Failed to place test call');
        return NextResponse.json(
            { status: 'error', message: 'Failed to place test call. Check Twilio configuration.' },
            { status: 502 },
        );
    }

    return NextResponse.json({
        success: true,
        data: { status: 'verifying', message: 'Calling your phone now. Let it ring and forward to VoxPop.' },
    });
}, { rateLimit: RATE_LIMITS.auth });
