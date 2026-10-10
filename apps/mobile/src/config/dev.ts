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
 * An auth-emulator address derivation, from when the dev-login route minted a
 * custom token that had to verify against a local auth emulator. Identity
 * phase 4 removed that client-side auth SDK from the app — dev-login now
 * receives the same session JWT + refresh token the real flow ends with, signed
 * by whichever BFF the app is pointed at. There is no client-side emulator
 * wiring left to do.
 */

import { WEB_URL } from './app';

/**
 * Re-exported from `config/app.ts`, where it now lives — the apps/web origin
 * stopped being a dev-only concern when AT-Proto sign-in shipped. Kept exported
 * here so existing importers don't have to care which module owns it.
 */
export { WEB_URL };

/**
 * Mirrors apps/web's `NEXT_PUBLIC_DEV_LOGIN`.
 *
 * A statement about the *stack* the app is pointed at:
 * `apps/web/src/app/api/auth/dev-login` 404s unless apps/web runs in
 * development with `NEXT_PUBLIC_DEV_LOGIN=true`, so a dev-login attempt without
 * it is a guaranteed failure worth refusing locally.
 *
 * Opt-in rather than inferred, because a dev build pointed at a deployed BFF is
 * a legitimate setup, and it should not offer a button that cannot work.
 */
export const DEV_LOGIN_ENABLED = process.env.EXPO_PUBLIC_DEV_LOGIN === 'true';

/**
 * Whether dev-login can work at all.
 *
 * Both conditions are the route's own preconditions, not ours: it needs to be
 * reachable, and it returns 404 unless apps/web is running in development
 * with dev-login enabled.
 *
 * This is *not* gated on `__DEV__`; that belongs at the call site, where Metro's
 * dead-code elimination can strip the branch from a production bundle.
 */
export const DEV_LOGIN_CONFIGURED = WEB_URL.length > 0 && DEV_LOGIN_ENABLED;
