import { NextRequest, NextResponse } from 'next/server';
import { getAtprotoOAuthClient } from '@/lib/atproto/client';
import { getAdminDb } from '@/lib/firebase/admin';
import { APP_CONFIG } from '@/config/app';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/atproto/callback
 * Handles the OAuth callback from the user's PDS (Bluesky).
 * Exchanges the authorization code for a session, extracts the DID,
 * and stores it on the user's Firestore profile.
 */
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

        // Store the AT Protocol identity on the user's Firestore profile
        const db = getAdminDb();
        await db.collection('users').doc(uid).update({
            bluesky: { handle, did },
        });

        console.log(`[AT Proto] Connected ${handle} (${did}) to user ${uid}`);

        return NextResponse.redirect(new URL('/settings?atproto=connected', APP_CONFIG.BASE_URL));
    } catch (error) {
        console.error('[AT Proto] Callback error:', error);
        const reason = encodeURIComponent(error instanceof Error ? error.message : 'unknown');
        return NextResponse.redirect(new URL(`/settings?atproto=error&reason=${reason}`, APP_CONFIG.BASE_URL));
    }
}
