
import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME, SESSION_DURATION_SECONDS } from '@/lib/constants';
import { sessionVerifier } from '@/lib/auth/session-verifier';
import logger from '@/lib/logger';

/**
 * PR-F3b stage 4: session-cookie minting moved off `firebase-admin`.
 * apps/web continues to OWN the cookie (per-origin Set-Cookie semantics),
 * but the actual `createSessionCookie` call now lives on core-api at
 * `POST /api/v1/system/auth/mint-session-cookie` (system-auth). This
 * file's old `adminAuth.createSessionCookie(...)` + the cookie-validity
 * check via `adminAuth.verifySessionCookie(...)` are replaced with an
 * HTTP fetch + the Stage 3 `sessionVerifier` respectively.
 *
 * Config required (already set for Stages 1 + 2 + 3):
 *   - `CORE_API_BASE_URL` — apps/web → core-api transport.
 *   - `SYSTEM_AUTH_TOKEN` — shared secret for system-auth.
 */

/**
 * Per-request timeout for the mint-session-cookie HTTP call. 5s is
 * generous for the underlying `adminAuth.createSessionCookie` round-trip
 * (typical p99 under 1s) and bounded enough that a hung core-api can't
 * indefinitely stall login.
 */
const MINT_TIMEOUT_MS = 5_000;

class MintInvalidTokenError extends Error {
    constructor() {
        super('ID token rejected by mint endpoint');
        this.name = 'MintInvalidTokenError';
    }
}

async function mintSessionCookie(idToken: string, expiresInMs: number): Promise<string> {
    const base = process.env.CORE_API_BASE_URL;
    const systemToken = process.env.SYSTEM_AUTH_TOKEN;
    if (!base || !systemToken) {
        throw new Error(
            'CORE_API_BASE_URL or SYSTEM_AUTH_TOKEN not configured — session cookie mint impossible',
        );
    }

    const res = await fetch(`${base.replace(/\/$/, '')}/api/v1/system/auth/mint-session-cookie`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${systemToken}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ idToken, expiresInMs }),
        signal: AbortSignal.timeout(MINT_TIMEOUT_MS),
    });

    if (res.status === 400) {
        // Distinguish "Firebase rejected the ID token" (INVALID_ID_TOKEN)
        // from "we sent a malformed body" — the latter is a programming
        // error and bubbles up as a 500; the former is the user's token
        // being expired/invalid, which we map back to 401 at the caller.
        const body = (await res.json().catch(() => null)) as
            | { error?: { code?: string } }
            | null;
        if (body?.error?.code === 'INVALID_ID_TOKEN') {
            throw new MintInvalidTokenError();
        }
        throw new Error(`mint-session-cookie 400: ${JSON.stringify(body)}`);
    }
    if (!res.ok) {
        throw new Error(`mint-session-cookie ${res.status}`);
    }

    const body = (await res.json()) as { success?: boolean; data?: { sessionCookie?: string } };
    if (!body?.success || !body.data?.sessionCookie) {
        throw new Error('mint-session-cookie returned a malformed envelope');
    }
    return body.data.sessionCookie;
}

/**
 * Ensures a session cookie is set if a valid ID token is provided.
 * If a valid session cookie already exists, it will be refreshed.
 * @param {NextRequest} request - The incoming request.
 * @returns {Promise<NextResponse>} A response object.
 */
export async function ensureSessionCookie(request: NextRequest) {
    const session = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
    let shouldClearCookie = false;

    try {
        // If a session cookie exists, verify it. PR-F3b stage 3 replaced
        // the firebase-admin verifier with a jose-based one; same
        // interface, no firebase-admin dependency.
        if (session) {
            await sessionVerifier.verifySessionCookie(session);
        }
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (_error) {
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

    let sessionCookie: string;
    try {
        sessionCookie = await mintSessionCookie(idToken, SESSION_DURATION_SECONDS * 1000);
    } catch (err) {
        if (err instanceof MintInvalidTokenError) {
            // Firebase rejected the ID token — surface as 401 same as
            // the pre-Stage-4 path did when adminAuth threw.
            const response = NextResponse.json(
                { status: 'error', message: 'Unauthorized' },
                { status: 401 },
            );
            if (shouldClearCookie) {
                response.cookies.delete(SESSION_COOKIE_NAME);
            }
            return response;
        }
        logger.error('[SessionManagement] mint-session-cookie failed', {
            err: err instanceof Error ? err.message : String(err),
        });
        return NextResponse.json(
            { status: 'error', message: 'Session creation failed' },
            { status: 500 },
        );
    }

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
}
