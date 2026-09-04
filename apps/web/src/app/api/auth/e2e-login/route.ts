import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { attachLoginCookies, completeServerLogin } from '@/lib/auth/server-login';
import { ensureDevUser } from '@/lib/auth/dev-identity';

/**
 * `POST /api/auth/e2e-login` — emulator-only Playwright auth bypass.
 *
 * Signs in as an **arbitrary caller-named uid**, so a spec can set up the
 * account state it wants to assert against. Hard-gated: only responds in
 * `test` or `development` NODE_ENV, and the BFF endpoint it calls carries its
 * own independent emulator gate.
 *
 * ## The difference from `/api/auth/dev-login`, which is the reason both exist
 *
 * dev-login signs in as one of two fixed, seeded fixtures, each with a complete
 * profile. This one takes any uid and leaves it **unonboarded** — a
 * `users/{uid}` document with an empty `handle`, which is exactly what the
 * BFF's signin path writes the first time it sees a uid.
 *
 * That state is the point, not a shortcut: `dashboard-protection.spec.ts`
 * asserts that such a user is redirected from `/people` to `/onboard`, and
 * `(dashboard)/layout` keys that redirect on the empty handle. Provisioning a
 * handle here would complete the onboarding and delete the behaviour under
 * test.
 *
 * ## It returns a session now, not a Firebase custom token
 *
 * It used to call `adminAuth.createCustomToken(uid)` and hand the token back
 * for the caller to redeem. Every step downstream of that is gone: identity
 * phase 1 removed the Firebase client SDK from the browser, phase 2 made the
 * BFF sign its own session JWTs, and `POST /api/v1/auth/session` has been
 * DELETE-only ever since. Both specs that used this had been exchanging the
 * token at Identity Toolkit and POSTing the result to `/api/auth/session`, a
 * path that has not existed for two identity phases — so they were failing, and
 * the endpoint was maintaining a credential nobody could spend.
 *
 * The BFF deliberately deleted its own `mintCustomToken` in identity phase 4,
 * retiring the `iam.serviceAccounts.signBlob` grant with it. Porting this
 * route's `createCustomToken` onto a system endpoint would have resurrected
 * both to serve a flow with no consumer, so it mints a real session instead —
 * through `completeServerLogin`, the same call the AT Protocol callback makes.
 * A test harness that authenticates differently from production is how auth
 * bugs stay invisible until they ship.
 */

/**
 * `uid` is caller-supplied and lands in a Firestore document path, so it is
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
    const useEmulators = process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR === 'true';
    const isDev = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';

    if (!isDev || !useEmulators) {
        console.warn('[e2e-login] Attempted access without emulator mode - blocked');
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
