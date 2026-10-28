import { NextRequest, NextResponse } from 'next/server';
import { attachLoginCookies, completeServerLogin } from '@/lib/auth/server-login';
import { ensureDevUser } from '@/lib/auth/dev-identity';

/**
 * The synthetic DID a dev session carries, so `/admin` works locally with no
 * manual step and no real OAuth ceremony (`specs/admin-dashboard.md` § 12).
 *
 * **This value must match `ADMIN_DIDS` in the local BFF environment** — the
 * BFF's allowlist is what actually decides, and a disagreement shows up as a
 * 404 on `/admin` that looks exactly like a routing bug. Same keep-in-sync
 * convention as the fixture uids above.
 *
 * It is `did:plc:dev…` rather than anything resolvable, and it only opens a
 * door because a *local* `ADMIN_DIDS` names it. Production's allowlist is a
 * Worker secret and has never heard of it, so this cannot be a backdoor even if
 * the dev-login guard below were somehow bypassed.
 *
 * It is written onto the **fixture**, not onto the mint call. The BFF stopped
 * accepting a caller-supplied DID (see `completeServerLogin`), which is what
 * made the claim forgeable by anything holding `SYSTEM_AUTH_TOKEN`. Linking it
 * to the dev user is also the more honest shortcut: a real admin's DID lives on
 * their account, so the dev one should too.
 */
const DEV_ADMIN_DID = 'did:plc:devadmin00000000000000000';

/**
 * The two seeded dev identities, keyed by the `as` field in the request body.
 *
 * There are two because a gate needs two accounts to test. Every paid feature
 * has a free→upsell path and a pro→feature path, and with only one fixture the
 * second was unreachable without hand-editing the database. Mirrors the users
 * created by `apps/vox-pop-api/scripts/seed-dev.ts` — keep the uids in sync.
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
        // The admin one — see `DEV_ADMIN_DID`.
        blueskyDid: DEV_ADMIN_DID,
    },
    pro: {
        uid: 'dev-pro-user-001',
        handle: 'devpro',
        displayName: 'Dev Pro User',
        phoneNumber: '+15555550199',
        // Its own DID, not the admin one. `users.bluesky_did` is unique, so the
        // two fixtures sharing one made whichever signed in second fail with a
        // 500 (a unique violation on the BFF's dev-users route). Not in
        // `ADMIN_DIDS`, so the paid fixture is not an admin.
        blueskyDid: 'did:plc:devpro0000000000000000000',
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
 * SECURITY: only responds when `NEXT_PUBLIC_DEV_LOGIN=true` AND NODE_ENV is
 * development/test. The BFF's `/api/v1/system/dev/users` carries
 * the same gate independently, so neither side is trusting the other's guard.
 *
 * ## It provisions through the BFF
 *
 * Provisioning the fixture user row goes to the BFF like every other write;
 * apps/web holds no database access of its own (`docs/tech-debt.md` § Drift #8).
 *
 * ## It requires the BFF to be running
 *
 * The BFF is the *issuer* of session JWTs — it holds the signing key — so
 * there is no local shortcut to fabricate one, and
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
    // apps/web's own dev-login flag. The BFF checks its own
    // `VOXPOP_LOCAL_DEV` regardless.
    const devLoginEnabled = process.env.NEXT_PUBLIC_DEV_LOGIN === 'true';
    const isDev = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';

    if (!isDev || !devLoginEnabled) {
        console.warn('[dev-login] Attempted access without dev-login enabled - blocked');
        return new NextResponse('Not Found', { status: 404 });
    }

    // Which seeded identity to sign in as. A body is optional — no body, or an
    // unrecognised value, lands on the free user, which is what every existing
    // caller expects.
    const body = await request.json().catch(() => null);
    const TEST_USER = resolveDevUser((body as { as?: unknown } | null)?.as);

    try {
        // Step 1: ensure the fixture identity exists — the user row, created
        // only if missing, shaped like the one the BFF's own signin path
        // creates. Diverging here would make dev-login's user unlike a real one.
        //
        // Normally a no-op: `npm run dev:stack` seeds all three fixture users
        // before the web server starts. It matters after a database reset, and
        // for anyone running `npm run dev` on its own.
        // The synthetic DID goes on the account, where the BFF's mint reads it
        // from. `ensureDevUser` backfills it onto a row the seed script already
        // created, so this works on a freshly seeded stack too.
        await ensureDevUser(TEST_USER);

        // Step 2: Issue the exact credential set a real login produces —
        // session JWT plus refresh token — through the exact same code path the
        // AT Protocol callback uses. That sameness is the point: a
        // dev-login-only shortcut is how auth bugs stay invisible until they
        // reach production.
        // No DID argument: the BFF resolves it from the fixture linked above.
        // The allowlist is still the gate.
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
