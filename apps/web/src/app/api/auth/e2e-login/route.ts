import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { attachLoginCookies, completeServerLogin } from '@/lib/auth/server-login';
import { ensureDevUser } from '@/lib/auth/dev-identity';

/**
 * `POST /api/auth/e2e-login` — dev-only Playwright auth bypass.
 *
 * Signs in as an **arbitrary caller-named uid**, so a spec can set up the
 * account state it wants to assert against. Hard-gated: only responds in
 * `test` or `development` NODE_ENV, and the BFF endpoint it calls carries its
 * own independent dev gate.
 *
 * ## The difference from `/api/auth/dev-login`, which is the reason both exist
 *
 * dev-login signs in as one of two fixed, seeded fixtures, each with a complete
 * profile. This one takes any uid and leaves it **unonboarded** — a user row
 * with an empty `handle`, which is exactly what the
 * BFF's signin path writes the first time it sees a uid.
 *
 * That state is the point, not a shortcut: `dashboard-protection.spec.ts`
 * asserts that such a user is redirected from `/people` to `/onboard`, and
 * `(dashboard)/layout` keys that redirect on the empty handle. Provisioning a
 * handle here would complete the onboarding and delete the behaviour under
 * test.
 *
 * ## It returns a real session
 *
 * It mints through `completeServerLogin`, the same call the AT Protocol
 * callback makes, rather than a test-only credential.
 * A test harness that authenticates differently from production is how auth
 * bugs stay invisible until they ship.
 */

/**
 * `uid` is caller-supplied and becomes a user-row key, so it is
 * validated here as well as at the BFF. The `claims` field this route used to
 * accept is gone with the custom token that carried it — nothing set it, and
 * a session JWT is not where arbitrary claims belong.
 */
const E2eLoginSchema = z.object({
    uid: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[^/]+$/, 'uid must not contain slashes')
        .refine((v) => v !== '.' && v !== '..', 'uid must not be a path segment'),
});

export async function POST(request: NextRequest) {
    const devLoginEnabled = process.env.NEXT_PUBLIC_DEV_LOGIN === 'true';
    const isDev = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';

    if (!isDev || !devLoginEnabled) {
        console.warn('[e2e-login] Attempted access without dev-login enabled - blocked');
        return new NextResponse('Not Found', { status: 404 });
    }

    const body = await request.json().catch(() => null);
    const parsed = E2eLoginSchema.safeParse(body);
    if (!parsed.success) {
        return NextResponse.json(
            { error: 'Invalid request body', issues: parsed.error.issues },
            { status: 400 },
        );
    }

    const { uid } = parsed.data;

    try {
        // No handle — see the module note. This leaves the user unonboarded.
        await ensureDevUser({ uid });

        const credentials = await completeServerLogin(uid);

        const response = NextResponse.json({
            status: 'success',
            uid,
            // Repeated in the body for the same reason dev-login does it: a
            // non-browser caller cannot read a per-origin `Set-Cookie`.
            accessToken: credentials.sessionJwt,
            accessExpiresAt: credentials.accessExpiresAt,
            refreshToken: credentials.refreshToken,
        });

        return attachLoginCookies(response, credentials, request.nextUrl.protocol === 'https:');
    } catch (error) {
        console.error('[e2e-login] Error:', error);
        return new NextResponse('Internal Server Error', { status: 500 });
    }
}
