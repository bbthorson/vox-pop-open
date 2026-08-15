import { REFRESH_TOKEN_TTL_SECONDS } from '@vox-pop/shared';

/**
 * Cookie carrying the **session JWT** — the one credential apps/web holds, read
 * by RSC on every gated render and by browser JS to build a Bearer header.
 *
 * Named `__session` for a reason that outlived its origin: Firebase Hosting /
 * App Hosting strips every cookie except this one from CDN-cached requests, so
 * renaming it would break caching behaviour that the deploy target still
 * depends on. The *contents* changed in identity phase 2 (a Firebase session
 * cookie became a JWT we sign); the name did not.
 *
 * ## Not HttpOnly, as of credential-collapse phase 4
 *
 * A second cookie, `vp_browser_token`, existed solely because browser JS cannot
 * read an HttpOnly one. It held a *different* credential — the opaque 30-day
 * `vps_` bearer — until phase 3, then the same JWT as this one, and phase 4
 * deleted it.
 *
 * Dropping `HttpOnly` here is what makes that deletion possible, and it is a
 * hardening rather than the concession it reads as. The value a script could
 * already read was good for **30 days** against every authenticated route; it
 * is now good for **15 minutes**, and the thing that renews it — the refresh
 * token in `vp_refresh` — stays HttpOnly and is never accepted as an API
 * credential. The XSS that could steal the old readable cookie could
 * impersonate the user for a month.
 *
 * What is genuinely given up: an attacker with script execution can now read
 * the credential RSC verifies, where before those were separate values. They
 * were the same value from phase 3 onward, so this codifies a property the
 * system already had rather than introducing one.
 */
export const SESSION_COOKIE_NAME = '__session';

/**
 * Cookie carrying the **refresh token** — HttpOnly, and never sent to any API.
 * Middleware spends it to mint a new session JWT. See
 * `apps/web/src/lib/auth/server-login.ts`.
 */
export const REFRESH_COOKIE_NAME = 'vp_refresh';

/**
 * How long the login cookies persist in the browser: 5 days, matching the
 * refresh token's own TTL.
 *
 * This is **cookie lifetime, not session lifetime**. The session JWT inside
 * `__session` expires every 15 minutes and is replaced by middleware; the
 * cookie outlives any single JWT deliberately, so that an expired-but-present
 * credential can be refreshed in place rather than presenting as a signed-out
 * user. Actual authority comes from the JWT's signed `exp` and from the
 * server-side refresh record — never from how long a browser chose to keep a
 * cookie.
 */
export const SESSION_DURATION_SECONDS = REFRESH_TOKEN_TTL_SECONDS;

/**
 * Refresh when the session JWT has less than this long to live: 5 minutes
 * against a 15-minute TTL.
 *
 * A third of the lifetime is a wide margin on purpose. It absorbs clock skew
 * between the browser, apps/web, and the BFF, and it means a user who is
 * actively navigating always refreshes on a request that is already in flight
 * — never on the one render where the token has just gone stale.
 */
export const SESSION_REFRESH_THRESHOLD_SECONDS = 5 * 60;
