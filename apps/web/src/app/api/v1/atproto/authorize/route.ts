import { NextRequest } from 'next/server';
import { protectedRoute } from '@vox-pop/bff-client/protectedRoute';
import { RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { getAtprotoOAuthClient, resolveAtprotoBaseUrl } from '@/lib/atproto/client';
import { z } from 'zod';
import { attachOAuthNonce, createOAuthNonce } from '@/lib/atproto/oauth-nonce';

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

    // Encode the user's UID and input handle in the state parameter so we can
    // associate the callback with the right user, plus a nonce binding the
    // ceremony to this browser (`oauth-nonce.ts`). The uid is still checked
    // against the caller's live session at the callback — the state says which
    // account the ceremony was *for*, and only the session says who is asking.
    const nonce = createOAuthNonce();
    const statePayload = JSON.stringify({ uid, handle, nonce });
    const state = Buffer.from(statePayload).toString('base64url');

    const url = await client.authorize(handle, {
        scope: 'atproto',
        state,
    });

    const res = jsonData({ url: url.toString() });
    attachOAuthNonce(res, nonce, req.nextUrl.protocol === 'https:');
    return res;
}, { rateLimit: RATE_LIMITS.write });
