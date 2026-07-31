/**
 * Runtime configuration that applies to every build, development or not.
 *
 * Distinct from `config/dev.ts`, which exists only to serve the `__DEV__`
 * dev-login button. `WEB_URL` started life there — dev-login was its only
 * consumer — but AT-Proto sign-in made the apps/web origin load-bearing in
 * production too, so it lives here now and `dev.ts` re-exports it.
 *
 * **Kept free of react-native imports**, for the same reason `dev.ts` is:
 * vitest runs these in a node environment with no React Native transform (see
 * vitest.config.ts).
 */

/**
 * The apps/web origin.
 *
 * Distinct from `EXPO_PUBLIC_API_URL` (the BFF). Three routes the app needs are
 * same-origin Next handlers on apps/web rather than BFF endpoints, because
 * that is where the AT Protocol OAuth client and its PDS-registered redirect
 * URI live:
 *
 *   - `POST /api/v1/atproto/authorize-login` — start the OAuth ceremony
 *   - `POST /api/v1/atproto/exchange-code`   — redeem the handoff code
 *   - `POST /api/auth/dev-login`             — `__DEV__` only
 *
 * On a physical device this MUST be the LAN IP of the machine running the
 * stack; `localhost` there is the *phone's* loopback. In a real deployment it
 * is the public apps/web origin.
 */
export const WEB_URL = (process.env.EXPO_PUBLIC_WEB_URL ?? '').replace(/\/$/, '');

/**
 * Deep link the in-app browser is expected to land on at the end of the OAuth
 * ceremony, and the `returnUrl` handed to `WebBrowser.openAuthSessionAsync`.
 *
 * Must stay in step with two other places, neither of which imports this:
 * the Android intent filter in `app.json` (`scheme: "voxpop"`, `host: "auth"`)
 * and `MOBILE_DEEP_LINK` in apps/web's `/api/v1/atproto/callback` route, which
 * hardcodes the target rather than accepting one from the client.
 */
export const AUTH_CALLBACK_URL = 'voxpop://auth/callback';
