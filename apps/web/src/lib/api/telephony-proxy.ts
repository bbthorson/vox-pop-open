import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { SESSION_COOKIE_NAME } from '@/lib/constants';

/**
 * Helpers for proxying call-forwarding + SIP webhook routes from apps/web
 * to apps/telephony.
 *
 * Two auth modes:
 *
 *   - **user-bearer proxy** (`proxyToTelephonyAsUser`) — for the
 *     /users/me/call-forwarding/* and /users/me/phone-lookup routes.
 *     apps/web's `protectedRoute` has already verified the caller is
 *     authenticated; this helper extracts the raw bearer (or session
 *     cookie, re-wrapped as a bearer) from the incoming request and
 *     forwards it to apps/telephony. apps/telephony then forwards the
 *     same bearer to core-api for the canonical persist.
 *
 *   - **system-auth proxy** (`proxyToTelephonyAsSystem`) — for the
 *     /webhooks/sip/* routes. The incoming request is unauthenticated
 *     (Twilio webhook); the proxy attaches `Bearer ${SYSTEM_AUTH_TOKEN}`
 *     when calling apps/telephony.
 *
 * Config:
 *   - `TELEPHONY_BASE_URL` — apps/telephony's base URL.
 *   - `SYSTEM_AUTH_TOKEN`  — shared secret for system-auth proxy mode.
 *
 * Both throw a 500 response (config error) if the relevant env var is
 * missing. The body/method are forwarded verbatim; only Authorization
 * + Content-Type / Content-Length headers are managed by the proxy.
 *
 * Status quo note: SIP webhook routes do NOT verify the Twilio signature
 * before forwarding (matches the pre-PR-E3 behavior). A follow-up will
 * add signature verification at this proxy layer — see PR description.
 */

const PROXY_TIMEOUT_MS = 15_000;

function getTelephonyBaseUrl(): string | NextResponse {
    const v = process.env.TELEPHONY_BASE_URL;
    if (!v || v.trim().length === 0) {
        return NextResponse.json(
            { status: 'error', message: 'Telephony service not configured' },
            { status: 500 },
        );
    }
    return v.replace(/\/$/, '');
}

function getSystemAuthToken(): string | NextResponse {
    const v = process.env.SYSTEM_AUTH_TOKEN;
    if (!v || v.trim().length === 0) {
        return NextResponse.json(
            { status: 'error', message: 'System auth not configured' },
            { status: 500 },
        );
    }
    return v;
}

async function extractUserBearer(req: NextRequest): Promise<string | null> {
    const authHeader = req.headers.get('authorization');
    if (authHeader?.startsWith('Bearer ')) {
        return authHeader.slice('Bearer '.length).trim() || null;
    }
    try {
        const cookieStore = await cookies();
        const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
        if (sessionCookie) return sessionCookie;
    } catch {
        // cookies() can throw in some edge contexts.
    }
    return null;
}

async function bodyForProxy(req: NextRequest): Promise<{ body?: BodyInit; contentType?: string } > {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'DELETE') {
        return {};
    }
    const contentType = req.headers.get('content-type') ?? undefined;
    const text = await req.text();
    if (text.length === 0) return {};
    return { body: text, contentType };
}

async function proxy(
    req: NextRequest,
    telephonyPath: string,
    authHeader: string,
): Promise<NextResponse> {
    const base = getTelephonyBaseUrl();
    if (base instanceof NextResponse) return base;

    const url = new URL(req.url);
    const qs = url.search; // includes leading '?' or ''
    const target = `${base}${telephonyPath.startsWith('/') ? telephonyPath : `/${telephonyPath}`}${qs}`;

    const { body, contentType } = await bodyForProxy(req);
    const headers: Record<string, string> = {
        authorization: authHeader,
    };
    if (contentType) headers['content-type'] = contentType;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);

    let res: Response;
    try {
        res = await fetch(target, {
            method: req.method,
            headers,
            body,
            signal: controller.signal,
        });
    } catch (err) {
        clearTimeout(timer);
        if (err instanceof Error && err.name === 'AbortError') {
            return NextResponse.json(
                { status: 'error', message: 'Telephony service timed out' },
                { status: 504 },
            );
        }
        return NextResponse.json(
            { status: 'error', message: 'Telephony service unreachable' },
            { status: 502 },
        );
    }
    clearTimeout(timer);

    // Stream the response back. Preserve content-type so XML (SIP TwiML)
    // and JSON both pass through untouched. 204 has no body.
    if (res.status === 204) {
        return new NextResponse(null, { status: 204 });
    }

    const respContentType = res.headers.get('content-type') ?? 'application/octet-stream';
    const respBody = await res.text();
    return new NextResponse(respBody, {
        status: res.status,
        headers: { 'content-type': respContentType },
    });
}

/**
 * Proxy the incoming user-authenticated request to apps/telephony.
 * Caller must wrap the route in `protectedRoute` first (this helper
 * does NOT verify auth — it only forwards the raw bearer).
 */
export async function proxyToTelephonyAsUser(
    req: NextRequest,
    telephonyPath: string,
): Promise<NextResponse> {
    const bearer = await extractUserBearer(req);
    if (!bearer) {
        return NextResponse.json(
            { status: 'error', message: 'Unauthorized' },
            { status: 401 },
        );
    }
    return proxy(req, telephonyPath, `Bearer ${bearer}`);
}

/**
 * Proxy the incoming (unauthenticated) request to apps/telephony with
 * system-auth. Used for SIP webhook routes — Twilio calls apps/web's
 * URL; this helper attaches the shared `SYSTEM_AUTH_TOKEN` when
 * forwarding to telephony.
 */
export async function proxyToTelephonyAsSystem(
    req: NextRequest,
    telephonyPath: string,
): Promise<NextResponse> {
    const token = getSystemAuthToken();
    if (token instanceof NextResponse) return token;
    return proxy(req, telephonyPath, `Bearer ${token}`);
}
