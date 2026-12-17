/**
 * Number of trusted reverse-proxy hops the platform appends to the RIGHT of
 * `X-Forwarded-For`. Only consulted on the XFF path (see `clientIpSource`).
 *
 * Firebase App Hosting fronted Cloud Run with **two** Google infrastructure
 * hops, confirmed empirically from production XFF chains (June 2026 H5
 * investigation — see `docs/security-audit-2026-06.md`). Every chain on the
 * Firebase App Hosting backends had the exact shape:
 *
 *     <client-ip>, <GCLB-ip 35.219.x>, <GFE-ip 192.178.13.x>
 *
 * The two rightmost entries are Google's load balancer and front-end (both
 * public Google ranges, so they can't be filtered by an is-private check); the
 * real client is the entry TWO hops in from the right. The original H5 fix used
 * 1 hop and so bucketed on the stable `35.219.x` GCLB IP — the diagnostic log in
 * `rate-limit.ts` showed `clientIp: 35.219.200.199` for every request, which is
 * how we caught it. With 2 hops the client is correctly extracted, and a client
 * that spoofs a leading XFF entry is ignored (we trust only what the edge
 * appended).
 *
 * Overridable via the `TRUSTED_PROXY_HOPS` env var so a future platform
 * topology change can be corrected without a code deploy. Falls back to 2 when
 * unset or non-numeric.
 *
 * Read per-request rather than once at module scope, for the same reason as
 * `clientIpSource` below.
 */
function trustedProxyHops(): number {
    const raw = Number(process.env.TRUSTED_PROXY_HOPS);
    return Number.isInteger(raw) && raw >= 0 ? raw : 2;
}

/**
 * Which header carries the client address on this deployment.
 *
 * `'cf'` reads `CF-Connecting-IP`; anything else keeps the XFF path, so an
 * unset or typo'd value fails to the stricter behavior rather than the looser
 * one. Set in `apps/vox-pop-api/wrangler.jsonc` vars.
 *
 * **This is why the limiter went global.** The BFF moved from Cloud Run to a
 * Cloudflare Worker in #912, and the Cloudflare edge does not send
 * `X-Forwarded-For` at all — it sends `CF-Connecting-IP`. `'unknown'` is a real
 * bucket rather than a bypass, so with XFF absent EVERY request on the service
 * shared one bucket: `read` (60/min), `write` (10 per 15 min), `auth` (5/min)
 * and `burst` (20/min) all became platform-wide limits. Publishing a prompt
 * 429'd on the first attempt of a session, and a 429 on `GET /users/me` reached
 * the dashboard as `requireProfile`'s "couldn't load your profile" bounce to
 * /onboard. Diagnosed 2026-08-21 off a live `wrangler tail`.
 *
 * apps/web hit this first, on 2026-08-10, and `packages/bff-client/rate-limit.ts`
 * has carried the fix since. This service kept the XFF-only reader — its copy's
 * doc comment still said "the BFF is still behind GCLB, so it stays on the XFF
 * path", which stopped being true ten days later. The two must stay in step;
 * that note is the one to update when either moves.
 *
 * Opt-in rather than auto-detected, matching apps/web: a "fall back to
 * CF-Connecting-IP when XFF is missing" rule is a bypass on any ingress an
 * attacker can reach directly, and the flag keeps that decision a reviewable
 * deploy-time fact rather than a runtime guess.
 *
 * Read per-request, not at module scope: on workerd a Worker's `vars` reach
 * `process.env` through a polyfill tied to request context, and whether a
 * top-level read sees them depends on when the module first evaluates. The cost
 * is one property read per request; the failure it avoids is silent.
 */
function clientIpSource(): 'cf' | 'xff' {
    return process.env.CLIENT_IP_SOURCE === 'cf' ? 'cf' : 'xff';
}

/**
 * Normalize an XFF entry: lowercase, and unwrap an IPv4-mapped IPv6 address
 * (`::ffff:203.0.113.7` → `203.0.113.7`) so the v4 filters + bucket key apply
 * to the embedded address rather than the wrapped form.
 */
function normalizeIp(ip: string): string {
    const lower = ip.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    return mapped ? mapped[1] : lower;
}

/**
 * Is this a well-formed IPv4 / IPv6 literal?
 *
 * Enforces this module's contract: callers get an address or `'unknown'`,
 * never arbitrary text. Without it a chain entry survives verbatim into the
 * rate-limit key and the `ipHash` abuse signature. The regression that
 * prompted this was a slash in that text: the document store the limiter used
 * at the time rejected it as an id, the limiter booked that as a *systemic*
 * failure, and five of them tripped the circuit breaker — disabling rate
 * limiting service-wide for 30s. Any store that rejects an odd key reopens that
 * hole, so collapsing to `'unknown'` keeps such requests in a real
 * (rate-limited) bucket.
 *
 * Only reachable if the `TRUSTED_PROXY_HOPS` offset lands on a client-supplied
 * entry rather than an edge-appended one — i.e. if a request reaches this
 * service over an ingress path whose hop count differs from the App Hosting
 * chain the offset is calibrated against. That's a topology assumption, not a
 * guarantee, and this is a security control: validate rather than assume.
 *
 * Expects an already-normalized (lowercased, v4-unwrapped) address.
 */
function isIpLiteral(ip: string): boolean {
    // IPv4 dotted quad, each octet 0–255.
    if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) {
        return ip.split('.').every((octet) => Number(octet) <= 255);
    }
    // IPv6. Deliberately permissive about group arrangement — the edge emits
    // well-formed addresses, so the job here is only to exclude values
    // carrying characters an address cannot contain (notably `/`).
    return ip.includes(':') && /^[0-9a-f:]+$/.test(ip);
}

/**
 * Private / loopback / reserved ranges collapse to `'unknown'` so they can't
 * share a single rate-limit bucket or inflate a single ipHash abuse signature.
 * Expects an already-normalized (lowercased, v4-unwrapped) address.
 */
function isNonRoutable(ip: string): boolean {
    return (
        ip === 'unknown' ||
        ip === 'localhost' ||
        // IPv4 private (RFC 1918), loopback (127/8), link-local (169.254/16),
        // and "this host" (0/8).
        ip.startsWith('10.') ||
        ip.startsWith('192.168.') ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip) ||
        ip.startsWith('127.') ||
        ip.startsWith('169.254.') ||
        ip.startsWith('0.') ||
        // IPv6 loopback (::1), unique-local (fc00::/7 → fc../fd..) and
        // link-local (fe80::/10 → fe8./fe9./fea./feb.).
        ip === '::1' ||
        ip.startsWith('fc') ||
        ip.startsWith('fd') ||
        /^fe[89ab]/.test(ip)
    );
}

/**
 * Validate one candidate address down to this module's contract: an IPv4/IPv6
 * literal, or `'unknown'`.
 *
 * Order matters — reject non-addresses before the range checks, so the range
 * predicates only ever see something shaped like an address.
 */
function sanitizeIp(raw: string | null | undefined): string {
    if (!raw) return 'unknown';
    const ip = normalizeIp(raw.trim());
    if (!isIpLiteral(ip)) return 'unknown';
    return isNonRoutable(ip) ? 'unknown' : ip;
}

/**
 * Validate and normalize a raw IP string to an IPv4/IPv6 literal or `'unknown'`.
 * Exported so trusted first-party proxy headers go through the exact same
 * validation and non-routable filtering as `CF-Connecting-IP` / `X-Forwarded-For`.
 */
export function sanitizeClientIp(raw: string | null | undefined): string {
    return sanitizeIp(raw);
}

/**
 * The rate-limit bucket for a client address: an IPv4 address as it is, an IPv6
 * address reduced to its /64 prefix (`2001:db8:1:2::`).
 *
 * A /64 is the smallest block an IPv6 subscriber is given, and a single host
 * can use any of its 2^64 addresses. Keyed on the full address, every per-IP
 * limit is one a v6 client steps around by changing its source address on each
 * request. The cost is that hosts sharing a /64 share a bucket, which is the
 * same trade the v4 key already makes for hosts behind one NAT.
 *
 * Takes the output of `extractClientIp` (a normalized literal or `'unknown'`).
 * An IPv6 form that cannot be expanded collapses to `'unknown'`, a real bucket,
 * never a bypass. The result carries no `/`: store keys have rejected one
 * before.
 *
 * Must stay identical to `rateLimitIpKey` in `packages/bff-client/rate-limit.ts`:
 * both sides build keys for the same store.
 */
export function rateLimitIpKey(ip: string): string {
    if (!ip.includes(':')) return ip;

    const halves = ip.split('::');
    if (halves.length > 2) return 'unknown';
    const head = halves[0] ? halves[0].split(':') : [];
    const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    const missing = 8 - head.length - tail.length;
    // Without `::` all eight groups must be present; with it, at least one is elided.
    if (halves.length === 1 ? missing !== 0 : missing < 1) return 'unknown';

    const groups = [...head, ...Array.from({ length: missing }, () => '0'), ...tail];
    if (!groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return 'unknown';

    const prefix = groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, ''));
    return `${prefix.join(':')}::`;
}

/**
 * Extract the client IP from the request.
 *
 * On Cloudflare (`CLIENT_IP_SOURCE=cf`) this is `CF-Connecting-IP`, a single
 * address the edge sets and overwrites — there is no chain and no hop count.
 *
 * Otherwise it is the entry `TRUSTED_PROXY_HOPS` positions in from the right of
 * `X-Forwarded-For` — the IP the trusted Google edge recorded for the
 * connecting client. Entries further left are client-supplied and spoofable;
 * the rightmost is the GFE itself. A chain too short to contain the client plus
 * the trusted hop(s) fails safe to `'unknown'` rather than trusting a
 * potentially client-spoofed single value.
 *
 * **Always returns an IPv4/IPv6 literal or `'unknown'`** — never arbitrary
 * header text. Callers rely on that: the value becomes a rate-limit bucket key
 * and an `ipHash` input.
 *
 * Takes the whole `Request` rather than one header string, so the source
 * decision lives here instead of at each call site. The string-taking version
 * this replaced could not read `CF-Connecting-IP` even in principle, which is
 * why setting `CLIENT_IP_SOURCE` on this service used to do nothing at all.
 *
 * Single source of truth — used by the rate-limit middleware and the
 * pending-uploads route.
 */
export function extractClientIp(req: Request): string {
    if (clientIpSource() === 'cf') {
        return sanitizeIp(req.headers.get('cf-connecting-ip'));
    }

    const forwarded = req.headers.get('x-forwarded-for');
    if (!forwarded) return 'unknown';

    const parts = forwarded.split(',').map((s) => s.trim()).filter(Boolean);
    const idx = parts.length - 1 - trustedProxyHops();
    return idx >= 0 ? sanitizeIp(parts[idx]) : 'unknown';
}
