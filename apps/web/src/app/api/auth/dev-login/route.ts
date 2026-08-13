import { NextRequest, NextResponse } from 'next/server';
import { attachLoginCookies, completeServerLogin } from '@/lib/auth/server-login';

/**
 * The two seeded dev identities, keyed by the `as` field in the request body.
 *
 * There are two because a gate needs two accounts to test. Every paid feature
 * has a free→upsell path and a pro→feature path, and with only one fixture the
 * second was unreachable without hand-editing Firestore. Mirrors the users
 * created by `apps/web/src/scripts/seed-dev-data.mjs` — keep the uids in sync.
 *
 * The **tier is not set here.** dev-login creates a profile only when one is
 * missing, and it writes the minimum a login needs; the seed script owns the
 * tier and its provenance. Setting `tier` from a login route would make the
 * shortcut a grant path, and `setUserTier` in the BFF is deliberately the only
 * one of those.
 */
const DEV_USERS = {
    free: {
        uid: 'dev-test-user-001',
        handle: 'devtester',
        displayName: 'Dev Test User',
        phoneNumber: '+15555555555',
    },
    pro: {
        uid: 'dev-pro-user-001',
        handle: 'devpro',
        displayName: 'Dev Pro User',
        phoneNumber: '+15555550199',
    },
} as const;

type DevUserKey = keyof typeof DEV_USERS;

/** `free` stays the default so existing callers (and Playwright) are unaffected. */
function resolveDevUser(as: unknown) {
    return DEV_USERS[as === 'pro' ? 'pro' : ('free' satisfies DevUserKey)];
}

/**
 * Dev Login Endpoint
 *
 * Signs in as a fixed test user without SMS/email verification, so local
 * development and AI browser testing don't need a real Bluesky round trip.
 *
 * SECURITY: only responds when the Firebase Auth Emulator is active AND
 * NODE_ENV is development/test. Production early-returns 404 before the
 * firebase-admin dynamic import, so the prod bundle never loads the SDK.
 *
 * ## It now requires the BFF to be running
 *
 * It used to mint credentials itself: custom token → emulator token exchange →
 * `adminAuth.createSessionCookie`, with the BFF call for the browser token
 * treated as optional so dev-login still worked on an emulators-only stack.
 *
 * Identity phase 2 ended that. The BFF is the *issuer* of session JWTs — it
 * holds the signing key — so there is no local shortcut to fabricate one, and
 * pretending otherwise would mean dev-login exercising a different auth path
 * than production. `npm run dev:stack` brings the BFF up anyway.
 *
 * ## It also serves apps/mobile, which needs the token in the BODY
 *
 * A native app cannot use the cookies: `Set-Cookie` is per-origin and the app
 * is not a browser on this one. So the response repeats the credentials in the
 * body as `accessToken` / `refreshToken`, which is exactly what the real mobile
 * login ends with (`/api/v1/atproto/exchange-code`) — the shortcut is the
 * ceremony, never the credential.
 *
 * One honest difference: `completeServerLogin` asks for a `browser` client, so
 * a dev session's refresh family lives 5 days rather than the 30 a real mobile
 * login gets. That is the wrong way round for a dev convenience and the right
 * way round for a shortcut — nothing here should be longer-lived than
 * production.
 *
 * It used to return `customToken` for the same purpose. Phase 2 dropped that
 * field without a mobile-side change, so `apps/mobile/src/auth/dev-login.ts`
 * had been parsing for a key that was no longer there — dev login on the
 * handset was broken from that merge until identity phase 4 restored a field it
 * can actually use.
 */
export async function POST(request: NextRequest) {
    // We check NEXT_PUBLIC_USE_FIREBASE_EMULATOR because FIREBASE_AUTH_EMULATOR_HOST
    // is set dynamically by admin.ts only when getAdminApp() is called.
    const useEmulators = process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR === 'true';
    const isDev = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';

    if (!isDev || !useEmulators) {
        console.warn('[dev-login] Attempted access without emulator mode - blocked');
        return new NextResponse('Not Found', { status: 404 });
    }

    // Which seeded identity to sign in as. A body is optional — no body, or an
    // unrecognised value, lands on the free user, which is what every existing
    // caller expects.
    const body = await request.json().catch(() => null);
    const TEST_USER = resolveDevUser((body as { as?: unknown } | null)?.as);

    // Dynamic import keeps the firebase-admin SDK out of the prod bundle —
    // evaluated only when isDev && useEmulators.
    const { getAdminAuth, getAdminDb } = await import('@/lib/firebase/admin');

    try {
        const adminAuth = getAdminAuth();
        const db = getAdminDb();

        // Step 1: Create or get the test user in Firebase Auth.
        //
        // Still a Firebase Auth record even though nothing verifies against
        // Firebase any more: `users/{uid}` documents are keyed by Auth uid
        // across the whole system, and the BFF's own signin path creates one.
        // Diverging here would make dev-login's user shaped unlike a real one.
        try {
            await adminAuth.getUser(TEST_USER.uid);
        } catch {
            const created = await adminAuth.createUser({
                uid: TEST_USER.uid,
                phoneNumber: TEST_USER.phoneNumber,
                displayName: TEST_USER.displayName,
            });
            console.log('[dev-login] Created test user:', created.uid);
        }

        // Step 2: Create user profile in Firestore if it doesn't exist
        const userDocRef = db.collection('users').doc(TEST_USER.uid);
        const userDoc = await userDocRef.get();

        if (!userDoc.exists) {
            await userDocRef.set({
                id: TEST_USER.uid,
                handle: TEST_USER.handle,
                // A plain Date, not `firestore.Timestamp.now()` — the admin SDK
                // stores it as a Timestamp either way, and this keeps the route
                // free of a direct firebase-admin import.
                createdAt: new Date(),
            });
            // Store PII in private subcollection only
            await db.collection('users').doc(TEST_USER.uid)
                .collection('private_data').doc('profile')
                .set({ phoneNumber: TEST_USER.phoneNumber }, { merge: true });
            console.log('[dev-login] Created user profile in Firestore');
        }

        // Step 3: Issue the exact credential set a real login produces —
        // session JWT plus refresh token — through the exact same code path the
        // AT Protocol callback uses. That sameness is the point: a
        // dev-login-only shortcut is how auth bugs stay invisible until they
        // reach production.
        const credentials = await completeServerLogin(TEST_USER.uid);

        const response = NextResponse.json({
            status: 'success',
            // For apps/mobile — see the module note. Harmless to the browser
            // caller, which reads the cookies and ignores the body.
            //
            // The JWT pair, not the opaque `vps_` this used to return: collapse
            // phase 3c moved the app onto it, and the refresh token is what
            // lets a dev session outlive the access token's 15 minutes.
            accessToken: credentials.sessionJwt,
            accessExpiresAt: credentials.accessExpiresAt,
            refreshToken: credentials.refreshToken,
            user: {
                uid: TEST_USER.uid,
                handle: TEST_USER.handle,
                phoneNumber: TEST_USER.phoneNumber,
            },
        });

        console.log('[dev-login] Successfully logged in as test user');
        return attachLoginCookies(response, credentials, request.nextUrl.protocol === 'https:');
    } catch (error) {
        console.error('[dev-login] Error:', error);
        return new NextResponse('Internal Server Error', { status: 500 });
    }
}
