import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@vox-pop/web-api/protectedRoute';
import { RATE_LIMITS } from '@vox-pop/web-api/rate-limit';
import { getAtprotoOAuthClient } from '@/lib/atproto/client';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

const AuthorizeSchema = z.object({
    handle: z.string().min(3, 'Handle is required'),
});

/**
 * POST /api/v1/atproto/authorize
 * Initiates AT Protocol OAuth flow. Returns the authorization URL
 * that the frontend should redirect the user to.
 */
export const POST = protectedRoute(async (req: NextRequest, { uid }) => {
    const body = await req.json();
    const validation = AuthorizeSchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Invalid handle', issues: validation.error.issues }, { status: 400 });
    }

    const { handle } = validation.data;

    const client = getAtprotoOAuthClient();

    // Encode the user's UID and input handle in the state parameter
    // so we can associate the callback with the right Firebase user.
    const statePayload = JSON.stringify({ uid, handle });
    const state = Buffer.from(statePayload).toString('base64url');

    const url = await client.authorize(handle, {
        scope: 'atproto',
        state,
    });

    return NextResponse.json({ url: url.toString() });
}, { rateLimit: RATE_LIMITS.write });
