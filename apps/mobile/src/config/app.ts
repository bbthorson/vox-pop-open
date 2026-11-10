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
 * The BFF origin — every `/api/v1/*` call except the three apps/web routes
 * above.
 *
 * Declared here rather than read from `process.env` at each use site because it
 * now has two consumers: `lib/api-client.ts` for ordinary requests, and
 * `auth/session-store.ts` for session renewal. Renewal cannot go through
 * `apiClient` — it is what `apiClient` calls to get a bearer, so routing it back
 * through would be a cycle — which is exactly the kind of split that lets two
 * copies of a host string drift apart.
 *
 * Same physical-device caveat as {@link WEB_URL}: `localhost` on a handset is
 * the phone's own loopback.
 */
export const API_URL = resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, isDevelopmentBuild());

/**
 * Is this a development bundle? `__DEV__` is Metro's answer and is `false` in
 * every release build. Outside Metro (the node test runner) the global does not
 * exist at all, so fall back to `NODE_ENV`.
 */
function isDevelopmentBuild(): boolean {
    return typeof __DEV__ !== 'undefined' ? __DEV__ : process.env.NODE_ENV !== 'production';
}

/**
 * `EXPO_PUBLIC_API_URL`, with the localhost default **only in development**.
 *
 * The default used to apply everywhere, so a release build made without the
 * variable shipped pointing at `http://localhost:8091`: the phone's own
 * loopback, over cleartext, where every request (sign-in and session renewal
 * included) goes to whatever happens to be listening. Failing at startup turns
 * a build that silently cannot work into one that says why.
 *
 * Exported for tests; a function declaration so it is hoisted above its use.
 */
export function resolveApiUrl(raw: string | undefined, isDevelopment: boolean): string {
    const value = raw?.trim();
    if (value) return value.replace(/\/$/, '');
    if (isDevelopment) return 'http://localhost:8091';
    throw new Error('EXPO_PUBLIC_API_URL is not set. A release build has no default API origin.');
}

/**
 * The public capture surface (apps/public — the voxpop.audio apex), scheme
 * included: the origin a share link points at.
 *
 * Mirrors `APP_CONFIG.PUBLIC_BASE_URL` in `@vox-pop/bff-client/config/app` —
 * both platforms produce the same link for the same prompt, so the default has
 * to be the same host. That module is off-limits here (it reads
 * `NEXT_PUBLIC_*`, which does not exist in Hermes), hence the parallel constant
 * rather than an import. The two are kept honest at the layer above: the link
 * itself is built by `@vox-pop/shared/types/prompt-share`, which both clients
 * hand their base URL to, so only the host can differ and never the format.
 *
 * Distinct from {@link WEB_URL}, the dashboard origin: a public profile and a
 * prompt's capture page are served by apps/public, not apps/web.
 */
export const PUBLIC_BASE_URL = (
    process.env.EXPO_PUBLIC_PUBLIC_BASE_URL || 'https://voxpop.audio'
).replace(/\/+$/, '');

/**
 * The same host without a scheme, for *displaying* a creator's public URL as
 * `PUBLIC_HOST/@handle` in the settings form and the onboarding handle step.
 *
 * Derived from {@link PUBLIC_BASE_URL} rather than parsed from the environment
 * a second time — matching `APP_CONFIG.PUBLIC_HOST` — so the URL shown while
 * picking a handle is the host the Share button will actually produce.
 */
export const PUBLIC_HOST = PUBLIC_BASE_URL.replace(/^https?:\/\//i, '');

/**
 * The embed surface (apps/embed — `embed.voxpop.audio`), scheme included: the
 * origin the copy-pasteable embed snippet points at.
 *
 * **Not {@link PUBLIC_BASE_URL}, and the difference is load-bearing.** apps/embed
 * is the chrome-less, cookie-less recorder that is safe to frame from any
 * third-party site. apps/public carries the responder session cookie and sends
 * `frame-ancestors 'none'`, and serves no `widget.js` at all — a snippet built
 * off it 404s and then refuses to frame. See `promptEmbedCode` in
 * `@vox-pop/shared/types/prompt-share`.
 *
 * Mirrors `APP_CONFIG.EMBED_BASE_URL` in `@vox-pop/bff-client/config/app`, for
 * the same reason {@link PUBLIC_BASE_URL} mirrors its counterpart: that module
 * reads `NEXT_PUBLIC_*`, which does not exist in Hermes.
 */
export const EMBED_BASE_URL = (
    process.env.EXPO_PUBLIC_EMBED_BASE_URL || 'https://embed.voxpop.audio'
).replace(/\/+$/, '');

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
