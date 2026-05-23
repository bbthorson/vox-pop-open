import { NextRequest, NextResponse } from 'next/server';
import { getAtprotoOAuthClient } from '@/lib/atproto/client';
import { APP_CONFIG } from '@/config/app';
import logger from '@/lib/logger';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/atproto/callback
 *
 * Handles the OAuth callback from the user's PDS (Bluesky). Exchanges
 * the authorization code for a session, extracts the DID + handle, and
 * stores them on the user's profile via core-api's bluesky-identity
 * system endpoint.
 *
 * Stays on apps/web because the OAuth callback URL is PDS-registered
 * to this origin (moving the registered URL across every PDS would be a
 * separate, much larger effort). PR-F3b stage 5 migrated the Firestore
 * write itself to `POST /api/v1/system/users/:uid/bluesky-identity` on
 * core-api — apps/web's role is now PDS-handshake orchestration only,
 * no direct database access.
 */

/**
 * Per-request timeout for the bluesky-identity HTTP call. 5s is
 * generous for a Firestore round-trip (typical p99 under 500ms) and
 * bounded enough that a hung core-api can't indefinitely stall the
 * post-OAuth redirect.
 */
const IDENTITY_WRITE_TIMEOUT_MS = 5_000;

async function writeBlueskyIdentity(
    uid: string,
    identity: { handle: string; did: string },
): Promise<{ ok: boolean; reason?: string }> {
    const base = process.env.CORE_API_BASE_URL;
    const systemToken = process.env.SYSTEM_AUTH_TOKEN;
    if (!base || !systemToken) {
        return { ok: false, reason: 'misconfig' };
    }

    const url = `${base.replace(/\/$/, '')}/api/v1/system/users/${encodeURIComponent(uid)}/bluesky-identity`;
    let res: Response;
    try {
        res = await fetch(url, {
            method: 'PUT',
            headers: {
                Authorization: `Bearer ${systemToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(identity),
            signal: AbortSignal.timeout(IDENTITY_WRITE_TIMEOUT_MS),
        });
    } catch (err) {
        logger.error('[AT Proto] bluesky-identity HTTP failed', {
            err: err instanceof Error ? err.message : String(err),
        });
        return { ok: false, reason: 'transport' };
    }

    if (res.status === 404) return { ok: false, reason: 'account_missing' };
    if (!res.ok) {
        const body = await res.text().catch(() => '');
        logger.error('[AT Proto] bluesky-identity rejected', { status: res.status, body });
        return { ok: false, reason: `upstream_${res.status}` };
    }
    return { ok: true };
}

export async function GET(req: NextRequest) {
    const params = req.nextUrl.searchParams;

    try {
        const client = getAtprotoOAuthClient();
        const { session, state } = await client.callback(params);

        // Decode the state to get the Firebase UID
        if (!state) {
            console.error('[AT Proto] Callback missing state parameter');
            return NextResponse.redirect(new URL('/settings?atproto=error&reason=missing_state', APP_CONFIG.BASE_URL));
        }

        let uid: string;
        let inputHandle: string;
        try {
            const decoded = JSON.parse(Buffer.from(state, 'base64url').toString());
            uid = decoded.uid;
            inputHandle = decoded.handle;
        } catch {
            console.error('[AT Proto] Failed to decode state');
            return NextResponse.redirect(new URL('/settings?atproto=error&reason=invalid_state', APP_CONFIG.BASE_URL));
        }

        const did = session.did;
        // Use the handle the user provided (which was validated by the PDS during auth)
        const handle = inputHandle;

        // PR-F3b stage 5: write via core-api system endpoint, not
        // firebase-admin directly. apps/web no longer has Firestore
        // access here.
        const result = await writeBlueskyIdentity(uid, { handle, did });
        if (!result.ok) {
            const reason = encodeURIComponent(result.reason ?? 'write_failed');
            return NextResponse.redirect(
                new URL(`/settings?atproto=error&reason=${reason}`, APP_CONFIG.BASE_URL),
            );
        }

        console.log(`[AT Proto] Connected ${handle} (${did}) to user ${uid}`);

        return NextResponse.redirect(new URL('/settings?atproto=connected', APP_CONFIG.BASE_URL));
    } catch (error) {
        console.error('[AT Proto] Callback error:', error);
        const reason = encodeURIComponent(error instanceof Error ? error.message : 'unknown');
        return NextResponse.redirect(new URL(`/settings?atproto=error&reason=${reason}`, APP_CONFIG.BASE_URL));
    }
}
