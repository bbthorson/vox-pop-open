import logger from './logger';
import { resolveSystemAuthToken } from './system-auth-token';

/**
 * Typed against the WHATWG `Request`/`Response`, not `next/server`.
 *
 * Nothing here ever needed Next: the only things touched are `req.headers.get`
 * and a JSON 429 body. `NextRequest`/`NextResponse` are subclasses of the
 * standard pair, so every existing apps/web caller still type-checks and a Next
 * route handler may return a plain `Response`.
 *
 * The narrower types were a hard blocker for apps/public, which is Astro on
 * Cloudflare Workers: importing this module dragged `next/server` into a Worker
 * bundle. That is why the oEmbed endpoint lost its rate limit in the Astro
 * migration rather than keeping it.
 */

/**
 * Rate-limit shim. Calls the sibling service's `POST
 * /api/v1/system/rate-limit/check` (system-auth, shared-secret bearer)
 * instead of touching Firestore directly via `firebase-admin`. PR-F3b
 * stage 1.
 *
 * Stream 4 F7 G2: the check endpoint moved off core-api onto the Vox Pop
 * BFF (which serves this route). The base is `VOXPOP_API_BASE_URL`; the
 * old `CORE_API_BASE_URL` fallback was retired in E2 when core-api was
 * deleted. If the base is unset the check fails OPEN (see below), so a
 * misconfigured deploy degrades to "no rate limiting", never to a 500.
 *
 * Public API is unchanged: callers still do
 *
 *   const result = await rateLimit(req, RATE_LIMITS.write);
 *   if (result) return result;
 *
 * and `result` is either `null` (proceed) or a fully-formed
 * `Response(429)` with the post-Phase-4 envelope shape
 * `{ success: false, error: { message, code: 'rate_limited' }, requestId }`.
 *
 * Behavior matches the previous Firestore-direct implementation:
 *   - Per-bucket contention fails CLOSED (remote returns 429, we return 429).
 *   - Systemic store errors on the remote fail OPEN (remote returns 200
 *     after the circuit there opens; we proceed). The remote's store is
 *     Postgres now, not Firestore — see the BFF's rate-limit middleware.
 *   - Transport errors on this side (timeout / unreachable BFF) fail
 *     OPEN — apps/web stays available even if the BFF is down. A local
 *     circuit breaker trips after 5 consecutive HTTP failures and skips
 *     the check for 30s, mirroring the remote's own store-error path.
 *   - Missing base URL or system-auth secret fails OPEN with a
 *     one-time error log — misconfig shouldn't 500 the app.
 *
 * Config required:
 *   - `VOXPOP_API_BASE_URL` (or `CORE_API_BASE_URL` fallback) — already
 *     used by the server-proxy HTTP client.
 *   - `SYSTEM_AUTH_TOKEN_PUBLIC` / `SYSTEM_AUTH_TOKEN_WEB` — this deployable's
 *     own system-auth secret, falling back to the legacy shared
 *     `SYSTEM_AUTH_TOKEN`. See `system-auth-token.ts`. Same value the
 *     telephony service uses for its sibling-service calls. Set in
 *     apphosting.yaml and `.env.local` for dev.
 */

export interface RateLimitOptions {
    limit: number;
    windowMs: number;
    message?: string;
    /** Unused; retained for source-compatibility with pre-PR-F3b callsites. */
    statusCode?: number;
    /**
     * Bucket discriminator — separates counters for presets that share a
     * client. Every preset MUST set this; see `bucketFor()` below.
     */
    bucket?: string;
}

/**
 * Named rate limit presets.
 * Use these instead of inline config objects in route handlers.
 *
 * Matched 1:1 with `RATE_LIMITS` in `apps/vox-pop-api/src/middleware/rate-limit.ts`
 * — the values flow over the wire to the same check function, so they
 * must agree exactly.
 */
export const RATE_LIMITS = {
    /** For create/update operations (10 per 15 min) */
    write: { bucket: 'write', limit: 10, windowMs: 15 * 60 * 1000 } satisfies RateLimitOptions,
    /** For read/list operations (60 per min) */
    read: { bucket: 'read', limit: 60, windowMs: 60 * 1000 } satisfies RateLimitOptions,
    /** For auth-sensitive operations (5 per min) */
    auth: { bucket: 'auth', limit: 5, windowMs: 60 * 1000 } satisfies RateLimitOptions,
    /** For uploads, deletes, and maintenance tasks (20 per hour) */
    hourly: { bucket: 'hourly', limit: 20, windowMs: 60 * 60 * 1000 } satisfies RateLimitOptions,
    /** For high-impact operations: org creation, AI generation (5 per hour) */
    sensitive: { bucket: 'sensitive', limit: 5, windowMs: 60 * 60 * 1000 } satisfies RateLimitOptions,
    /** For frequent writes: session management, autosave (20 per min) */
    burst: { bucket: 'burst', limit: 20, windowMs: 60 * 1000 } satisfies RateLimitOptions,
    /** For moderate operations: RSS imports (10 per min) */
    standard: { bucket: 'standard', limit: 10, windowMs: 60 * 1000 } satisfies RateLimitOptions,
    /** For bulk export pages (10 per min) */
    export: { bucket: 'export', limit: 10, windowMs: 60 * 1000 } satisfies RateLimitOptions,
} as const;

/**
 * Bucket segment of the Firestore key.
 *
 * Without this, every preset shared one `ratelimit_<ip>` doc: the 60/min
 * `read` checks a client makes while browsing incremented the same counter
 * `write` (10 per 15 min) then tested, so ordinary reads exhausted the write
 * allowance and creates 429'd. Presets must count independently.
 *
 * Must stay identical to `bucketFor()` in
 * `apps/vox-pop-api/src/middleware/rate-limit.ts` — both sides write the same
 * `rate_limits` collection, so a divergence silently splits or merges buckets.
 */
export function bucketFor(options: RateLimitOptions): string {
    return options.bucket ?? `${options.limit}x${options.windowMs}`;
}

/**
 * Number of trusted reverse-proxy hops appended to the RIGHT of
 * `X-Forwarded-For` on this backend's ingress.
 *
 * apps/web is served by Firebase App Hosting, which fronts its Cloud Run
 * service with **two** Google infrastructure hops — the same topology the
 * June 2026 H5 investigation measured for the (then-App-Hosting) BFF and the
 * reason `apps/vox-pop-api/src/lib/client-ip.ts` reads 2 hops in. Confirmed for
 * *this* backend 2026-07-21: every `httpRequest.remoteIp` in the `vox-pop`
 * App Hosting service logs is a GFE address in `192.178.13.x` (14/14 sampled),
 * byte-for-byte H5's documented `<GFE-ip 192.178.13.x>` hop — so the ingress
 * chain is `<client>, <GCLB 35.219.x>, <GFE 192.178.13.x>` here too. Taking the
 * rightmost entry (the old behavior) therefore bucketed every request on the
 * stable GFE IP, making `auth` (5/min) and `burst` (20/min) effectively global.
 *
 * Overridable via `TRUSTED_PROXY_HOPS` (apphosting.web.yaml) so a platform
 * topology change — or a 2-vs-3 XFF-entry surprise the `remoteIp` sample can't
 * settle — is a config flip, not a redeploy. The `[rate-limit] xff diagnostic`
 * log below is the detector: if the extracted `clientIp` starts showing a
 * Google infra IP (`35.219.x`/`192.178.13.x`) or `unknown`, the hop count
 * moved. Falls back to 2 when unset or non-numeric.
 *
 * Must stay in step with `TRUSTED_PROXY_HOPS` in
 * `apps/vox-pop-api/src/lib/client-ip.ts` — both sides share the same ingress.
 *
 * Read per-request for the same defensive reason as `clientIpSource()` below.
 */
function trustedProxyHops(): number {
    const raw = Number(process.env.TRUSTED_PROXY_HOPS);
    return Number.isInteger(raw) && raw >= 0 ? raw : 2;
}

/**
 * Normalize an XFF entry: lowercase, and unwrap an IPv4-mapped IPv6 address
 * (`::ffff:203.0.113.7` → `203.0.113.7`) so the v4 filters + bucket key apply
 * to the embedded address rather than the wrapped form.
 *
 * Mirrors `normalizeIp` in `apps/vox-pop-api/src/lib/client-ip.ts`.
 */
function normalizeIp(ip: string): string {
    const lower = ip.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    return mapped ? mapped[1] : lower;
}

/**
 * Is this a well-formed IPv4 / IPv6 literal?
 *
 * Enforces `extractClientIp`'s contract: an address or `'unknown'`, never
 * arbitrary header text. Junk would otherwise reach the rate-limit key, and
 * the BFF's check endpoint rejects slash-bearing keys with a 400 — which this
 * shim books as a failure, tripping the circuit breaker and disabling rate
 * limiting for 30s. Collapsing to `'unknown'` keeps such requests in a real
 * (rate-limited) bucket instead.
 *
 * Expects an already-normalized (lowercased, v4-unwrapped) address.
 * Mirrors `isIpLiteral` in `apps/vox-pop-api/src/lib/client-ip.ts`.
 */
function isIpLiteral(ip: string): boolean {
    if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) {
        return ip.split('.').every((octet) => Number(octet) <= 255);
    }
    return ip.includes(':') && /^[0-9a-f:]+$/.test(ip);
}

/**
 * Private / loopback / reserved ranges collapse to `'unknown'` so they can't
 * share a single rate-limit bucket. Expects an already-normalized address.
 * Mirrors `isNonRoutable` in `apps/vox-pop-api/src/lib/client-ip.ts`.
 */
function isNonRoutable(ip: string): boolean {
    return (
        ip === 'unknown' ||
        ip === 'localhost' ||
        ip.startsWith('10.') ||
        ip.startsWith('192.168.') ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip) ||
        ip.startsWith('127.') ||
        ip.startsWith('169.254.') ||
        ip.startsWith('0.') ||
        ip === '::1' ||
        ip.startsWith('fc') ||
        ip.startsWith('fd') ||
        /^fe[89ab]/.test(ip)
    );
}

/**
 * Which header carries the client IP, because the two edges disagree.
 *
 * - `'xff'` (default) — Google's ingress, which sends `X-Forwarded-For`.
 * - `'cf'` — Cloudflare Workers, which **does not send `X-Forwarded-For` at
 *   all** and puts the client address in `CF-Connecting-IP` instead.
 *
 * This is opt-in per deployment rather than "sniff whichever header is
 * present", and that is deliberate. `CF-Connecting-IP` is only trustworthy on
 * a request that actually arrived through Cloudflare's edge, which overwrites
 * it; anywhere else it is an ordinary client-supplied header. The App Hosting
 * origin is still reachable directly at `35.219.200.205` as the cutover's
 * rollback path, so a fallback that trusted `CF-Connecting-IP` whenever XFF
 * was missing would hand anyone a rate-limit bypass by hitting the origin with
 * a forged header. An explicit var means the trust decision is made once, by
 * whoever knows what sits in front of the process.
 *
 * Set in `apps/web/wrangler.jsonc` vars. Anything other than `'cf'` keeps the
 * XFF path, so an unset or typo'd value fails to the safer behavior.
 *
 * Read per-request rather than once at module scope. On workerd a Worker's
 * `vars` reach `process.env` through a polyfill tied to request context, and
 * whether a top-level read sees them depends on when the module first
 * evaluates. This is defensive — it was NOT observed failing — but the cost is
 * one property read per request and the failure mode it avoids is silent.
 */
function clientIpSource(): 'cf' | 'xff' {
    return process.env.CLIENT_IP_SOURCE === 'cf' ? 'cf' : 'xff';
}

/**
 * Validate one candidate address down to `extractClientIp`'s contract:
 * an IPv4/IPv6 literal, or `'unknown'`.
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
 * Extract the client IP from the request.
 *
 * On Cloudflare (`CLIENT_IP_SOURCE=cf`) this is `CF-Connecting-IP`, a single
 * address the edge sets and overwrites — there is no chain and no hop count.
 *
 * Otherwise it is the entry `TRUSTED_PROXY_HOPS` positions in from the right of
 * `X-Forwarded-For` — the IP the trusted Google edge recorded for the
 * connecting client. Entries further left are client-supplied and spoofable;
 * the rightmost is the GFE itself. A chain too short to contain the client +
 * the trusted hop(s) fails safe to `'unknown'` rather than trusting a
 * potentially client-spoofed single value.
 *
 * **Always returns an IPv4/IPv6 literal or `'unknown'`** — the value becomes a
 * Firestore doc-id segment, so arbitrary text must not survive to the key.
 *
 * `'unknown'` is a real bucket, not a bypass, which is what made the Cloudflare
 * case bite: with XFF absent, EVERY request shared one bucket and the `auth`
 * (5/min) and `burst` (20/min) presets became global — five sign-in attempts by
 * anyone locked out sign-in for everyone. Observed live on the Worker
 * 2026-08-10, immediately after the DNS cutover; App Hosting was unaffected
 * because GCLB does send XFF.
 *
 * Ported from the BFF's `client-ip.ts` 2026-07-21 to close the hop-count
 * divergence flagged 2026-07-16 (was: rightmost/1-hop, which bucketed every
 * request on the shared Google infra IP — see `TRUSTED_PROXY_HOPS` above).
 *
 * This paragraph used to end "note the BFF is still behind GCLB, so it stays on
 * the XFF path", and that sentence went stale ten days later when #912 moved the
 * BFF to a Worker. Nothing failed loudly — the BFF's copy simply returned
 * 'unknown' for every request and quietly made all four of its rate-limit
 * presets platform-wide, which surfaced on 2026-08-21 as a prompt that would not
 * publish and a login that landed on /onboard. Both copies are on the CF path
 * now. The "must stay in step" note above covers this choice as well as the hop
 * count: a deployment target that moves for one of them moves for both.
 */
export function extractClientIp(req: Request): string {
    if (clientIpSource() === 'cf') {
        return sanitizeIp(req.headers.get('cf-connecting-ip'));
    }

    const forwarded = req.headers.get('x-forwarded-for');
    if (!forwarded) return 'unknown';

    const parts = forwarded.split(',').map(s => s.trim()).filter(Boolean);
    const idx = parts.length - 1 - trustedProxyHops();
    return idx >= 0 ? sanitizeIp(parts[idx]) : 'unknown';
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
 * Mirrors `rateLimitIpKey` in `apps/vox-pop-api/src/lib/client-ip.ts`, and must
 * stay identical to it: both sides build keys for the same store.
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

// --- Local HTTP-failure circuit breaker ---
// Persists across requests within a Cloud Run instance. Trips after
// CIRCUIT_FAILURE_THRESHOLD consecutive HTTP transport failures (timeout,
// network unreachable, 5xx from core-api), then skips the check for
// CIRCUIT_COOLDOWN_MS. Resets on any successful HTTP response (including
// 429 — the remote is reachable, we're just over the limit).
let consecutiveFailures = 0;
let circuitOpenUntil = 0;
const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_COOLDOWN_MS = 30_000;

/**
 * Bound the upstream call so a hung core-api can't add seconds to apps/web
 * latency. Typical end-to-end for the rate-limit check is 10–50ms; 1s
 * leaves 20× headroom over the typical case while keeping a single
 * upstream hang to ~1s of added latency before the local circuit
 * breaker takes over (5 failures × 1s = the breaker trips after ~5s
 * of degraded mode, then 30s of skipped checks).
 */
const HTTP_TIMEOUT_MS = 1_000;

/**
 * Rate-limit check. Returns a `Response(429)` if limited, `null` if
 * allowed. See file header for behavior + failure semantics.
 *
 * `customKey` overrides the IP-derived key. Use it when rate-limiting by
 * uid rather than IP (e.g., authenticated routes via `protectedRoute`).
 */
export async function rateLimit(
    req: Request,
    options: RateLimitOptions,
    customKey?: string,
): Promise<Response | null> {
    // Local circuit breaker: HTTP transport keeps failing — skip the check.
    if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
        if (Date.now() < circuitOpenUntil) {
            logger.warn('[RateLimit] Circuit open — skipping rate check');
            return null;
        }
        // Cooldown expired — allow one probe attempt
        consecutiveFailures = CIRCUIT_FAILURE_THRESHOLD - 1;
    }

    const ip = extractClientIp(req);
    // Hop-count detector for the 2026-07-21 port: emits the raw XFF chain and
    // the IP we extracted, so a known-source request can re-confirm the
    // TRUSTED_PROXY_HOPS offset. If `clientIp` starts showing a Google infra
    // range (35.219.x / 192.178.13.x) or `unknown`, flip TRUSTED_PROXY_HOPS in
    // apphosting.web.yaml. Mirrors the BFF's H5 probe.
    //
    // CONFIRMED 2026-08-05 by a real sign-in: the chain is 3 entries
    // (`203.0.113.66, 35.219.200.205, 192.178.13.x`) and the default 2 hops
    // lands exactly on the client — settling the 2-vs-3 entry-count question
    // the `remoteIp` sample couldn't.
    //
    // At DEBUG since that confirmation, matching the BFF's line: at info this
    // wrote a client IP to Cloud Logging on every rate-limited request, which
    // is retained PII nobody is reading. Kept rather than deleted so the
    // detector survives; raise the level to re-arm it.
    logger.debug(
        {
            source: clientIpSource(),
            xff: req.headers.get('x-forwarded-for'),
            cfConnectingIp: req.headers.get('cf-connecting-ip'),
            clientIp: ip,
        },
        '[rate-limit] client-ip diagnostic',
    );
    const key = `ratelimit_${bucketFor(options)}_${customKey || rateLimitIpKey(ip)}`;

    // Strip a trailing slash so `${base}/api/v1/...` can't produce a
    // double slash (some proxies 404 on it). Matches session-management.ts.
    const base = process.env.VOXPOP_API_BASE_URL?.replace(/\/$/, '');
    // Both names, because this module is compiled into two Workers — the
    // apps/web one and the apps/public one — and cannot tell which it is. Each
    // deployment sets one; both are on this route's caller allowlist.
    const systemToken = resolveSystemAuthToken(['public', 'web']);
    if (!base || !systemToken) {
        // Misconfig — fail OPEN so missing config doesn't 500 every request.
        // The repeated log is the alarm; the request still goes through.
        logger.error(
            '[RateLimit] VOXPOP_API_BASE_URL or a system-auth secret not configured — failing open',
        );
        return null;
    }

    const requestId = req.headers.get('x-request-id') ?? '';

    let res: Response;
    try {
        res = await fetch(`${base}/api/v1/system/rate-limit/check`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${systemToken}`,
                'Content-Type': 'application/json',
                'X-Request-ID': requestId,
            },
            body: JSON.stringify({
                key,
                limit: options.limit,
                windowMs: options.windowMs,
                message: options.message,
            }),
            signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        });
    } catch (err) {
        // Transport-layer failure: timeout, DNS, refused, etc. Count toward
        // the local circuit breaker. Same posture as the previous Firestore
        // systemic-error path: fail OPEN so a core-api outage doesn't take
        // down apps/web.
        consecutiveFailures++;
        if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
            circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
            logger.error(
                { err },
                `[RateLimit] Circuit breaker opened after ${CIRCUIT_FAILURE_THRESHOLD} HTTP failures — cooling down ${CIRCUIT_COOLDOWN_MS / 1000}s`,
            );
        } else {
            logger.error({ err }, '[RateLimit] HTTP transport error — failing open');
        }
        return null;
    }

    // 429: caller is over the limit (or per-bucket contention upstream).
    // Got a real response → reset the local circuit breaker; the remote is
    // healthy, we're just blocked.
    if (res.status === 429) {
        consecutiveFailures = 0;
        return Response.json(
            {
                success: false,
                error: {
                    message: options.message || 'Too many requests',
                    code: 'rate_limited',
                },
                requestId,
            },
            { status: 429 },
        );
    }

    // Other non-OK: 400 (programming error on our side), 401 (system-auth
    // misconfig), 5xx (core-api degraded). Fail OPEN — same posture as
    // transport errors. Count toward the circuit breaker.
    if (!res.ok) {
        consecutiveFailures++;
        if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
            circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
            logger.error(
                `[RateLimit] Circuit breaker opened after ${CIRCUIT_FAILURE_THRESHOLD} non-OK responses — cooling down ${CIRCUIT_COOLDOWN_MS / 1000}s. Last status: ${res.status}`,
            );
        } else {
            logger.error(`[RateLimit] core-api returned ${res.status} — failing open`);
        }
        return null;
    }

    // 200: allowed. Reset the circuit breaker.
    consecutiveFailures = 0;
    return null;
}
