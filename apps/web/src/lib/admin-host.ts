/**
 * The operator console's hostname, and the origin derived from it.
 *
 * `specs/admin-dashboard.md` § 4 puts the console on `admin.voxpop.audio`, on
 * its own origin, served by the *same* `vox-pop-inbox` Worker as the creator
 * dashboard — one app, two hostnames, `middleware.ts` branching on `Host`. The
 * argument is cookie isolation: `attachSessionCookies` sets host-only cookies
 * (no `domain` attribute), so a distinct hostname gets a genuinely separate
 * cookie jar with no change to how cookies are issued, and one XSS in the
 * creator dashboard stops being an admin compromise.
 *
 * **Unset is the sanctioned interim** — the console lives at `/admin` on the
 * inbox host until `ADMIN_HOST` is set, carrying that shared-origin risk while
 * it lasts. Everything downstream is written to be a no-op when it is unset, so
 * setting the variable (plus attaching the Custom Domain) performs the move.
 *
 * Lives in its own module because two runtimes need it: `middleware.ts` (edge)
 * routes on it, and the AT Proto OAuth client (node) derives its client
 * identity from it. Nothing here does more than read an environment variable,
 * which is safe in both.
 */

/** The bare hostname, or null when the console has not been split out yet. */
export function adminHost(): string | null {
    return process.env.ADMIN_HOST?.trim().toLowerCase() || null;
}

/**
 * The console's origin (`https://admin.voxpop.audio`), or null when unset.
 *
 * Always https: this is a public hostname behind Cloudflare, and the AT Proto
 * OAuth client would reject a plain-http non-loopback redirect URI anyway.
 */
export function adminOrigin(): string | null {
    const host = adminHost();
    return host ? `https://${host}` : null;
}

/** Strip the port — `Host` carries one in local dev and the config will not. */
export function requestHostname(host: string | null | undefined): string {
    return (host ?? '').split(':')[0].toLowerCase();
}

/**
 * Is this request addressed to the console's hostname?
 *
 * False whenever `ADMIN_HOST` is unset, which keeps every caller on its
 * pre-split behaviour during the interim.
 */
export function isAdminHostRequest(host: string | null | undefined): boolean {
    const admin = adminHost();
    return admin !== null && requestHostname(host) === admin;
}
