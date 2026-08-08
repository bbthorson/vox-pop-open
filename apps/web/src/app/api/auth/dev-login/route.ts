import { NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME, SESSION_DURATION_SECONDS } from '@vox-pop/web-api/constants';
import { BROWSER_TOKEN_COOKIE_NAME } from '@/lib/auth/server-login';

/**
 * Ask the BFF for an opaque browser session. Best-effort: dev-login predates
 * the BFF and must still work when it isn't running (the emulators-only path),
 * so a failure here logs and returns null rather than breaking local sign-in.
 */
async function mintDevBrowserToken(uid: string): Promise<string | null> {
    const base = process.env.VOXPOP_API_BASE_URL;
    const systemToken = process.env.SYSTEM_AUTH_TOKEN;
    if (!base || !systemToken) return null;

    try {
        const res = await fetch(`${base.replace(/\/$/, '')}/api/v1/system/auth/browser-session`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${systemToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ uid }),
            signal: AbortSignal.timeout(5_000),
        });
        if (!res.ok) {
            console.warn('[dev-login] browser-session mint returned', res.status);
            return null;
        }
        const body = await res.json();
        return body?.data?.token ?? null;
    } catch (err) {
        console.warn('[dev-login] browser-session mint failed', err);
        return null;
    }
}

// Test user configuration
const TEST_USER = {
    uid: 'dev-test-user-001',
    handle: 'devtester',
    displayName: 'Dev Test User',
    phoneNumber: '+15555555555',
};

/**
 * Dev Login Endpoint
 *
 * Creates a session cookie for a test user WITHOUT requiring Firebase client auth.
 * This enables AI browser testing and local development without SMS/email verification.
 *
 * SECURITY: Only works when Firebase Auth Emulator is active.
 *
 * PR-F3b stage 5: replaced static `firebase-admin` imports with dynamic
 * imports gated by the NODE_ENV check. Combined with the
 * `firebase-admin` move to `devDependencies` in apps/web/package.json,
 * production runtime no longer ships firebase-admin at all.
 */
export async function POST() {
    // Security check: Only allow in development with emulator flag enabled
    // We check NEXT_PUBLIC_USE_FIREBASE_EMULATOR because FIREBASE_AUTH_EMULATOR_HOST
    // is set dynamically by admin.ts only when getAdminApp() is called.
    const useEmulators = process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR === 'true';
    const isDev = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';

    if (!isDev || !useEmulators) {
        console.warn('[dev-login] Attempted access without emulator mode - blocked');
        return new NextResponse('Not Found', { status: 404 });
    }

    // Dynamic imports keep the firebase-admin SDK out of the prod bundle.
    // Both modules are evaluated only when isDev && useEmulators.
    const { getAdminAuth, getAdminDb } = await import('@/lib/firebase/admin');
    const { firestore } = await import('firebase-admin');

    try {
        const adminAuth = getAdminAuth();
        const db = getAdminDb();

        // Step 1: Create or get the test user in Firebase Auth
        let user;
        try {
            user = await adminAuth.getUser(TEST_USER.uid);
        } catch {
            // User doesn't exist, create them
            user = await adminAuth.createUser({
                uid: TEST_USER.uid,
                phoneNumber: TEST_USER.phoneNumber,
                displayName: TEST_USER.displayName,
            });
            console.log('[dev-login] Created test user:', user.uid);
        }

        // Step 2: Create user profile in Firestore if it doesn't exist
        const userDocRef = db.collection('users').doc(TEST_USER.uid);
        const userDoc = await userDocRef.get();

        if (!userDoc.exists) {
            await userDocRef.set({
                id: TEST_USER.uid,
                handle: TEST_USER.handle,
                createdAt: firestore.Timestamp.now(),
            });
            // Store PII in private subcollection only
            await db.collection('users').doc(TEST_USER.uid)
                .collection('private_data').doc('profile')
                .set({ phoneNumber: TEST_USER.phoneNumber }, { merge: true });
            console.log('[dev-login] Created user profile in Firestore');
        }

        // Step 3: Create a custom token
        const customToken = await adminAuth.createCustomToken(TEST_USER.uid);

        // Step 4: Exchange custom token for ID token via emulator REST API
        // The emulator provides a REST endpoint for this
        const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;

        const signInResponse = await fetch(
            `http://${emulatorHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    token: customToken,
                    returnSecureToken: true,
                }),
            }
        );

        if (!signInResponse.ok) {
            const errorText = await signInResponse.text();
            console.error('[dev-login] Failed to exchange token:', errorText);
            throw new Error('Failed to exchange custom token for ID token');
        }

        const signInData = await signInResponse.json();
        const idToken = signInData.idToken;

        // Step 5: Create session cookie
        const sessionCookie = await adminAuth.createSessionCookie(idToken, {
            expiresIn: SESSION_DURATION_SECONDS * 1000,
        });

        // Step 6: Mint the opaque browser token, so dev-login produces the same
        // pair of credentials as the real AT Protocol login (identity phase 1):
        // an HttpOnly session cookie for RSC, plus a readable bearer for
        // `authenticatedApi`. Without this, local dev would be the only
        // environment still depending on the browser's Firebase SDK.
        const browserToken = await mintDevBrowserToken(TEST_USER.uid);

        // Step 7: Set cookies and return success. `customToken` is still
        // returned for the moment because the dev-login *page* signs in with it;
        // that call goes away with the rest of the browser Firebase SDK.
        const response = NextResponse.json({
            status: 'success',
            customToken,
            user: {
                uid: TEST_USER.uid,
                handle: TEST_USER.handle,
            },
        });

        response.cookies.set(SESSION_COOKIE_NAME, sessionCookie, {
            maxAge: SESSION_DURATION_SECONDS,
            httpOnly: true,
            secure: false, // Dev mode, no HTTPS required
            path: '/',
            sameSite: 'lax',
        });

        if (browserToken) {
            response.cookies.set(BROWSER_TOKEN_COOKIE_NAME, browserToken, {
                maxAge: SESSION_DURATION_SECONDS,
                httpOnly: false, // Readable — sent as a Bearer header.
                secure: false,
                path: '/',
                sameSite: 'lax',
            });
        }

        console.log('[dev-login] Successfully logged in as test user');
        return response;

    } catch (error) {
        console.error('[dev-login] Error:', error);
        return new NextResponse('Internal Server Error', { status: 500 });
    }
}
