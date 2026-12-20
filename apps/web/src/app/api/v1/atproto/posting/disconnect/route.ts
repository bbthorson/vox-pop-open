import { NextRequest } from 'next/server';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { verifyOrigin } from '@vox-pop/bff-client/security';
import { bffAuthStore, canonicalRequest, getAtprotoAuth } from '@/lib/atproto/auth';
import { requireViewerWithDid } from '@/lib/atproto/posting-server';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/atproto/posting/disconnect
 *
 * Revokes the stored Atmosphere posting OAuth session on the PDS (best effort)
 * and deletes it from the session store. Sign-in is unaffected.
 */
export async function POST(req: NextRequest) {
    const csrfResult = verifyOrigin(req);
    if (csrfResult) return csrfResult;

    const rateLimitResult = await rateLimit(req, RATE_LIMITS.write);
    if (rateLimitResult) return rateLimitResult;

    const viewer = await requireViewerWithDid(req);
    if (!viewer) return jsonError('Not authenticated', 401);

    if (viewer.did) {
        const origin = new URL(canonicalRequest(req).url).origin;
        const session = await getAtprotoAuth().restore(viewer.did, { origin }).catch(() => null);
        await session?.signOut().catch(() => undefined);
        await bffAuthStore().delete(`oauth:${viewer.did}`).catch(() => undefined);
    }

    return jsonData({ connected: false });
}
