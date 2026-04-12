import { NextRequest, NextResponse } from 'next/server';
import { serializeIvrResponse } from '@/services/ivr';
import {
    getForwardingConfig,
    updateVerificationStatus,
} from '@/services/ivr';
import type { IvrResponse } from '@/services/ivr';

/**
 * POST /api/v1/webhooks/sip/verify-callback?uid=...
 *
 * Twilio calls this when our outbound verification call is answered.
 * If the call was forwarded back through the user's carrier, the
 * ForwardedFrom or Called headers will match the user's config.
 */
export async function POST(req: NextRequest) {
    const uid = req.nextUrl.searchParams.get('uid');

    if (!uid) {
        const fail: IvrResponse = [
            { type: 'say', text: 'Verification error. Missing user reference.' },
            { type: 'hangup' },
        ];
        return new NextResponse(serializeIvrResponse(fail), {
            headers: { 'Content-Type': 'text/xml' },
        });
    }

    try {
        const formData = await req.formData();
        const forwardedFrom = formData.get('ForwardedFrom') as string | null;
        const called = formData.get('Called') as string | null;

        const config = await getForwardingConfig(uid);

        if (!config) {
            const fail: IvrResponse = [
                { type: 'say', text: 'No forwarding configuration found.' },
                { type: 'hangup' },
            ];
            return new NextResponse(serializeIvrResponse(fail), {
                headers: { 'Content-Type': 'text/xml' },
            });
        }

        // Check if the call was actually forwarded back to us
        let verified = false;

        if (config.tier === 'paid' && called && called === config.voxpopNumber) {
            // Paid tier: the call arrived on the dedicated number
            verified = true;
        } else if (config.tier === 'free' && forwardedFrom && forwardedFrom === config.phoneNumber) {
            // Free tier: ForwardedFrom header matches the user's phone
            verified = true;
        }

        if (verified) {
            await updateVerificationStatus(uid, 'verified');
            const success: IvrResponse = [
                { type: 'say', text: 'Your VoxPop call forwarding is now verified and active. Goodbye.' },
                { type: 'hangup' },
            ];
            return new NextResponse(serializeIvrResponse(success), {
                headers: { 'Content-Type': 'text/xml' },
            });
        } else {
            await updateVerificationStatus(
                uid,
                'failed',
                'Call forwarding header not detected. Your carrier may not support the ForwardedFrom header.',
            );
            const fail: IvrResponse = [
                { type: 'say', text: 'We could not verify call forwarding from your carrier. Please check your settings or consider upgrading to a dedicated number. Goodbye.' },
                { type: 'hangup' },
            ];
            return new NextResponse(serializeIvrResponse(fail), {
                headers: { 'Content-Type': 'text/xml' },
            });
        }
    } catch (error) {
        console.error('[Verify Callback] Error:', error);
        const fail: IvrResponse = [
            { type: 'say', text: 'An error occurred during verification.' },
            { type: 'hangup' },
        ];
        return new NextResponse(serializeIvrResponse(fail), {
            headers: { 'Content-Type': 'text/xml' },
        });
    }
}
