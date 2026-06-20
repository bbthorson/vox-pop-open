import { NextRequest, NextResponse } from 'next/server';
import { getAtprotoOAuthClient } from '@/lib/atproto/client';
import { rateLimit, RATE_LIMITS } from '@vox-pop/web-api/rate-limit';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

const BodySchema = z.object({
    handle: z.string().min(3, 'Handle is required'),
});

/**
 * POST /api/v1/atproto/authorize-login
 *
 * Initiates an AT Protocol OAuth flow for unauthenticated login — the user
 * is NOT required to have an active Firebase session. Encodes
 * `{ mode: 'login', handle }` in the state parameter so the callback
 * can distinguish this from the "connect Bluesky to existing account" flow.
 *
 * Returns the PDS authorization URL; the caller redirects the user there.
 */
export async function POST(req: NextRequest) {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.auth);
    if (rateLimitResult) return rateLimitResult;

    let body: unknown;
    try {
        body = await req.json();
    } catch {
        return NextResponse.json({ status: 'error', message: 'Invalid JSON body' }, { status: 400 });
    }

    const validation = BodySchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json(
            { status: 'error', message: 'Invalid handle', issues: validation.error.issues },
            { status: 400 },
        );
    }

    const { handle } = validation.data;

    try {
        const client = getAtprotoOAuthClient();
        const statePayload = JSON.stringify({ mode: 'login', handle });
        const state = Buffer.from(statePayload).toString('base64url');
        const url = await client.authorize(handle, { scope: 'atproto', state });
        return NextResponse.json({ url: url.toString() });
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to initiate Bluesky login';
        return NextResponse.json({ status: 'error', message }, { status: 502 });
    }
}
