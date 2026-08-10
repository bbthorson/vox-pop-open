/**
 * Local-development configuration.
 *
 * Everything here exists to serve the `__DEV__` dev-login button on the sign-in
 * screen (see `src/auth/dev-login.ts`). That button lets the replies inbox,
 * prompts, relationships and settings be built and demoed against real seeded
 * data without standing up a tunnel for the AT-Proto OAuth flow every time.
 *
 * ## What used to be here
 *
 * `deriveAuthEmulatorUrl` / `AUTH_EMULATOR_URL`, which fed
 * `auth().useEmulator()` so the Firebase custom token the dev-login route minted
 * would verify against the local Auth emulator rather than production. Identity
 * phase 4 took the Firebase client SDK out of the app entirely — dev-login now
 * receives the same opaque `vps_` session the real flow ends with, and the BFF
 * resolves it by Firestore record on whichever stack it is pointed at. There is
 * no client-side emulator wiring left to do.
 */

import { WEB_URL } from './app';

/**
 * Re-exported from `config/app.ts`, where it now lives — the apps/web origin
 * stopped being a dev-only concern when AT-Proto sign-in shipped. Kept exported
 * here so existing importers don't have to care which module owns it.
 */
export { WEB_URL };

/**
 * Mirrors apps/web's `NEXT_PUBLIC_USE_FIREBASE_EMULATOR`.
 *
 * Now purely a statement about the *stack* the app is pointed at, not about
 * anything this app does with Firebase: `apps/web/src/app/api/auth/dev-login`
 * 404s unless it is running in development against the emulators, so a dev-login
 * attempt without it is a guaranteed failure worth refusing locally.
 *
 * Opt-in rather than inferred, because a dev build pointed at a deployed BFF is
 * a legitimate setup, and it should not offer a button that cannot work.
 */
export const USE_FIREBASE_EMULATOR = process.env.EXPO_PUBLIC_USE_FIREBASE_EMULATOR === 'true';

/**
 * Whether dev-login can work at all.
 *
 * Both conditions are the route's own preconditions, not ours: it needs to be
 * reachable, and it returns 404 unless apps/web is running in development
 * against the emulators.
 *
 * This is *not* gated on `__DEV__`; that belongs at the call site, where Metro's
 * dead-code elimination can strip the branch from a production bundle.
 */
export const DEV_LOGIN_CONFIGURED = WEB_URL.length > 0 && USE_FIREBASE_EMULATOR;
