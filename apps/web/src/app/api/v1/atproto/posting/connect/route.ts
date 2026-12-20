import { NextRequest } from 'next/server';
import { z } from 'zod';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { verifyOrigin } from '@vox-pop/bff-client/security';
import logger from '@vox-pop/bff-client/logger';
import { canonicalRequest, getAtprotoAuth } from '@/lib/atproto/auth';
import { ATMOSPHERE_POST_SCOPE, isSafeReturnPath } from '@/lib/atproto/posting-scope';
import { requireViewerWithDid } from '@/lib/atproto/posting-server';

export const dynamic = 'force-dynamic';

const BodySchema = z.object({
    returnTo: z.string().optional(),
});

/**
 * POST /api/v1/atproto/posting/connect
 *
 * Starts an opt-in OAuth consent flow asking for `ATMOSPHERE_POST_SCOPE` only.
 * Existing sign-ins are never re-prompted (`specs/future/bluesky-posting.md` § 2.1).
 */
export async function POST(req: NextRequest) {
    const csrfResult = verifyOrigin(req);
    if (csrfResult) return csrfResult;

    const rateLimitResult = await rateLimit(req, RATE_LIMITS.write);
    if (rateLimitResult) return rateLimitResult;

    const viewer = await requireViewerWithDid(req);
    if (!viewer) return jsonError('Not authenticated', 401);
    if (!viewer.did) {
        return jsonError('Link an AT Protocol account before connecting posting.', 400);
    }

    let rawBody: unknown = {};
    try {
        const text = await req.text();
        if (text) rawBody = JSON.parse(text);
    } catch {
        return jsonError('Invalid JSON body', 400);
    }
    const parsed = BodySchema.safeParse(rawBody);
    if (!parsed.success) return jsonError('Invalid request body', 400);

    const returnTo =
        parsed.data.returnTo && isSafeReturnPath(parsed.data.returnTo)
            ? parsed.data.returnTo
            : '/settings/account';

    const result = await getAtprotoAuth().authorize(canonicalRequest(req), {
        handle: viewer.handle || viewer.did,
        extraScope: ATMOSPHERE_POST_SCOPE,
        context: {
            mode: 'connect-posting',
            did: viewer.did,
            returnTo,
        },
    });

    if (!result.ok) {
        logger.error(
            { err: result.cause, error: result.error, did: viewer.did },
            '[AT Proto] posting connect authorize failed',
        );
        return jsonError('Could not start posting connection.', result.status);
    }

    const res = jsonData({ url: result.url });
    for (const cookie of result.cookies) res.headers.append('Set-Cookie', cookie);
    return res;
}
