import { z } from 'zod';
import { DEV_LOGIN_CONFIGURED, WEB_URL } from '@/config/dev';
import { saveSession } from './session-store';

/**
 * `__DEV__`-only sign-in against apps/web's dev-login route.
 *
 * **Why this exists.** The real sign-in path — AT-Proto OAuth via the
 * web-brokered handoff in `atproto-login.ts` — spans apps/web, the BFF, a
 * one-time code handoff, and a custom URL scheme, and needs a public tunnel to
 * exercise end-to-end because the PDS has to reach the callback. The rest of
 * the app — the replies inbox, prompts, relationships, settings — needs nothing
 * from it except *a signed-in user*.
 * `apps/web/src/app/api/auth/dev-login/route.ts` returns its `sessionToken` in
 * the JSON body, not only as a cookie, which is exactly the credential this app
 * carries. Combined with `VOXPOP_ANTIPHONY_STUB=true` in `npm run dev:stack`,
 * that puts the app in front of real seeded prompts and replies without
 * standing up a tunnel first.
 *
 * **This was broken between identity phase 2 and phase 4.** The route used to
 * answer with `customToken`; phase 2 stopped returning it (apps/web had nothing
 * left to exchange one for) without a change here, so this parsed for a key that
 * no longer existed and every dev login failed on the shape check. Phase 4 gave
 * it `sessionToken`, and collapse phase 3c replaced that with the JWT pair — the
 * same credential the real flow ends with each time, which is the property worth
 * keeping: the shortcut is the ceremony, never the credential. The schema below
 * is why each of those renames surfaced as a clear parse failure rather than a
 * session saved with an `undefined` token.
 *
 * **Scope.** The route signs in as one fixed test user — uid
 * `dev-test-user-001`, handle `devtester` — which is the same user
 * `apps/web/src/scripts/seed-dev-data.mjs` seeds the fixtures against. There is
 * no user selection here and there should not be; `seed-user-jane` exists as a
 * *replier* in those fixtures, not as a second inbox to log into.
 *
 * **This is not the real auth path and must never become it.** The route is
 * hard-404'd outside development-with-emulators, so there is no production
 * surface to attack, but the guards below are restated locally anyway: a
 * function that mints a session for a known uid should not rely on a server it
 * cannot see to be the only thing stopping it.
 */

/**
 * The subset of the dev-login response this cares about.
 *
 * Parsed rather than cast — the route is dev-only and nothing type-checks the
 * two ends against each other, so a rename on the web side should surface as a
 * clear parse failure and not as a session saved with an `undefined` token.
 * That is not hypothetical: see the phase-2 breakage in the module note.
 */
const DevLoginResponseSchema = z.object({
    status: z.literal('success'),
    accessToken: z.string().min(1),
    accessExpiresAt: z.string().min(1),
    refreshToken: z.string().min(1),
    user: z.object({
        uid: z.string().min(1),
        handle: z.string(),
        phoneNumber: z.string().nullable().optional(),
    }),
});

/**
 * Sign in as the seeded dev user.
 *
 * Throws with a message worth showing the user — every failure here is a
 * misconfigured local stack, and the useful signal is *which* part.
 */
export async function devLogin(): Promise<void> {
    // Restated rather than assumed. `DEV_LOGIN_CONFIGURED` is a build-time
    // constant, so this whole function folds away in a production bundle only
    // if nothing reaches it; the guard makes that true by construction.
    if (!__DEV__ || !DEV_LOGIN_CONFIGURED) {
        throw new Error(
            'Dev login is unavailable. It needs a development build with EXPO_PUBLIC_WEB_URL set and EXPO_PUBLIC_USE_FIREBASE_EMULATOR=true.',
        );
    }

    let response: Response;
    try {
        response = await fetch(`${WEB_URL}/api/auth/dev-login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
        });
    } catch {
        // The overwhelmingly likely cause, and the one that costs the most time
        // to diagnose from a bare "Network request failed".
        throw new Error(
            `Could not reach apps/web at ${WEB_URL}. On a physical device EXPO_PUBLIC_WEB_URL must be the machine's LAN IP, not localhost.`,
        );
    }

    if (response.status === 404) {
        // The route's own guard: not development, or the emulator flag is off.
        throw new Error(
            'apps/web returned 404 for dev-login. That route only exists when apps/web runs in development with NEXT_PUBLIC_USE_FIREBASE_EMULATOR=true — check `npm run dev:stack` is up.',
        );
    }
    if (!response.ok) {
        throw new Error(`Dev login failed (HTTP ${response.status}).`);
    }

    const parsed = DevLoginResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
        throw new Error('Dev login returned an unexpected response shape.');
    }

    const { accessToken, accessExpiresAt, refreshToken, user } = parsed.data;
    await saveSession({
        accessToken,
        accessExpiresAt,
        refreshToken,
        user: { uid: user.uid, phoneNumber: user.phoneNumber ?? null },
    });
    console.log(`[dev-login] Signed in as ${user.handle} (${user.uid})`);
}
