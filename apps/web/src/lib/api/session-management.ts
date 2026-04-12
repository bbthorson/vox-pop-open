
import { getAdminAuth, isUsingEmulator } from '@/lib/firebase/admin';
import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME, SESSION_DURATION_SECONDS } from '@/lib/constants';

/**
 * Ensures a session cookie is set if a valid ID token is provided.
 * If a valid session cookie already exists, it will be refreshed.
 * @param {NextRequest} request - The incoming request.
 * @returns {Promise<NextResponse>} A response object.
 */
export async function ensureSessionCookie(request: NextRequest) {
    const session = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
    const adminAuth = getAdminAuth();
    let shouldClearCookie = false;

    try {
        // If a session cookie exists, verify it.
        if (session) {
            await adminAuth.verifySessionCookie(session, !isUsingEmulator());
        }
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (error) {
        // If verification fails, we should clear the invalid cookie.
        // We track this intent and apply it to the response later.
        shouldClearCookie = true;
    }

    // Get the ID token from the Authorization header.
    const idToken = request.headers.get('Authorization')?.split('Bearer ')[1];
    if (!idToken) {
        const response = NextResponse.json({ status: 'error', message: 'Unauthorized' }, { status: 401 });
        if (shouldClearCookie) {
            response.cookies.delete(SESSION_COOKIE_NAME);
        }
        return response;
    }

    try {
        // Create the session cookie and set it.
        const sessionCookie = await adminAuth.createSessionCookie(idToken, { expiresIn: SESSION_DURATION_SECONDS * 1000 });
        const response = NextResponse.json({ status: 'success' }, { status: 200 });

        // Determine if we should set the 'Secure' flag.
        // We set 'Secure' if the request is served over HTTPS.
        // This handles:
        // 1. Production (HTTPS) -> Secure: true
        // 2. Localhost (HTTP) -> Secure: false
        // 3. Local Network IP (HTTP) -> Secure: false (Fixes the loop issue)
        const isSecure = request.nextUrl.protocol === 'https:';

        response.cookies.set(SESSION_COOKIE_NAME, sessionCookie, {
            maxAge: SESSION_DURATION_SECONDS,
            httpOnly: true,
            secure: isSecure,
            path: '/',
            sameSite: 'lax',
        });

        return response;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (error) {
        // ID token is invalid, return 401.
        const response = NextResponse.json({ status: 'error', message: 'Unauthorized' }, { status: 401 });
        if (shouldClearCookie) {
            response.cookies.delete(SESSION_COOKIE_NAME);
        }
        return response;
    }
}
