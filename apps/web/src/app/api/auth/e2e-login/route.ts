import { NextResponse } from 'next/server';

/**
 * `POST /api/auth/e2e-login` — emulator-only Playwright auth bypass.
 *
 * Generates a Firebase custom token for an arbitrary `uid` so tests can
 * sign in without going through phone OTP. Hard-gated: only responds in
 * `test` or `development` NODE_ENV. Production builds early-return 404
 * BEFORE the firebase-admin dynamic import, so the prod bundle never
 * loads the SDK.
 *
 * PR-F3b stage 5: replaced the static `firebase-admin` import with a
 * dynamic one so the prod build can omit it. Combined with the
 * `firebase-admin` move to `devDependencies` in apps/web/package.json,
 * production runtime no longer ships firebase-admin at all.
 */
export async function POST(request: Request) {
    if (process.env.NODE_ENV !== 'test' && process.env.NODE_ENV !== 'development') {
        return new NextResponse('Not found', { status: 404 });
    }

    // Dynamic import keeps the firebase-admin SDK out of the prod bundle.
    // Statically importing would pull it into every Next.js chunk that
    // even mentions this route. Safe to do here because we've already
    // proven we're not in production.
    const { getAdminAuth } = await import('@/lib/firebase/admin');

    try {
        const { uid, claims } = await request.json();
        if (!uid) {
            return new NextResponse('UID is required', { status: 400 });
        }

        const auth = getAdminAuth();
        const customToken = await auth.createCustomToken(uid, claims);

        return NextResponse.json({ token: customToken });
    } catch (error) {
        console.error('E2E login error:', error);
        return new NextResponse('Internal Server Error', { status: 500 });
    }
}
