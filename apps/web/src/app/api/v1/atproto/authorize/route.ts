import { NextRequest } from 'next/server';
import { protectedRoute } from '@vox-pop/bff-client/protectedRoute';
import { RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { getAtprotoOAuthClient, resolveAtprotoBaseUrl } from '@/lib/atproto/client';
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
        return jsonError('Invalid handle', 400);
    }

    const { handle } = validation.data;

    // Per-origin: on the console's hostname this is a different OAuth client
    // with its own redirect URIs (`specs/admin-dashboard.md` § 4).
    const client = getAtprotoOAuthClient(resolveAtprotoBaseUrl(req));

    // Encode the user's UID and input handle in the state parameter
    // so we can associate the callback with the right Firebase user.
    const statePayload = JSON.stringify({ uid, handle });
    const state = Buffer.from(statePayload).toString('base64url');

    const url = await client.authorize(handle, {
        scope: 'atproto',
        state,
    });

    return jsonData({ url: url.toString() });
}, { rateLimit: RATE_LIMITS.write });
