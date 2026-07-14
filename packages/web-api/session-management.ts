
import { cookies } from 'next/headers';
import { NextRequest } from 'next/server';
import { jsonData, jsonError } from './route-envelope';
import { SESSION_COOKIE_NAME, SESSION_DURATION_SECONDS } from './constants';
import { sessionVerifier } from './session-verifier';
import logger from './logger';

/**
 * PR-F3b stage 4: session-cookie minting moved off `firebase-admin`.
 * apps/web continues to OWN the cookie (per-origin Set-Cookie semantics),
 * but the actual `createSessionCookie` call lives on a sibling service at
 * `POST /api/v1/system/auth/mint-session-cookie` (system-auth). This
 * file's old `adminAuth.createSessionCookie(...)` + the cookie-validity
 * check via `adminAuth.verifySessionCookie(...)` are replaced with an
 * HTTP fetch + the Stage 3 `sessionVerifier` respectively.
 *
 * Stream 4 F7 G1: the mint endpoint moved off the retiring core-api onto
 * the Vox Pop BFF. We now prefer `VOXPOP_API_BASE_URL` and fall back to
 * `CORE_API_BASE_URL` so the flip is a deploy-ordering concern, not a
 * hard cutover — same as the atproto client repoint.
 *
 * Config required:
 *   - `VOXPOP_API_BASE_URL` (or `CORE_API_BASE_URL` fallback) — apps/web
 *     → BFF transport.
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
    const base = process.env.VOXPOP_API_BASE_URL ?? process.env.CORE_API_BASE_URL;
    const systemToken = process.env.SYSTEM_AUTH_TOKEN;
    if (!base || !systemToken) {
        throw new Error(
            'VOXPOP_API_BASE_URL (or CORE_API_BASE_URL) or SYSTEM_AUTH_TOKEN not configured — session cookie mint impossible',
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
    } catch (_error) {
        // If verification fails, we should clear the invalid cookie.
        // We track this intent and apply it to the response later.
        shouldClearCookie = true;
    }

    // Get the ID token from the Authorization header.
    const idToken = request.headers.get('Authorization')?.split('Bearer ')[1];
    if (!idToken) {
        const response = jsonError('Unauthorized', 401);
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
            const response = jsonError('Unauthorized', 401);
            if (shouldClearCookie) {
                response.cookies.delete(SESSION_COOKIE_NAME);
            }
            return response;
        }
        logger.error({ err }, '[SessionManagement] mint-session-cookie failed');
        return jsonError('Session creation failed', 500);
    }

    const response = jsonData(null);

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
