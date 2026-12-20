import { NextRequest } from 'next/server';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { hasKeptPostingSession, requireViewerWithDid } from '@/lib/atproto/posting-server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/atproto/posting/status
 *
 * Returns whether the signed-in creator currently has a kept Atmosphere posting
 * session stored for their linked DID. Never refreshes PDS tokens.
 */
export async function GET(req: NextRequest) {
    const viewer = await requireViewerWithDid(req);
    if (!viewer) return jsonError('Not authenticated', 401);

    const connected = viewer.did ? await hasKeptPostingSession(viewer.did) : false;
    return jsonData({
        connected,
        did: viewer.did,
        handle: viewer.handle,
    });
}
