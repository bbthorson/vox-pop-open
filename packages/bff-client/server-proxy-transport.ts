import 'server-only';
import { z } from 'zod';
import { runtimeRegistry } from './runtime-registry';
import { resolveSystemAuthToken } from './system-auth-token';

/**
 * The RSC read path's base URL, served by the Vox Pop BFF.
 * Required — its absence throws at the first read rather than degrading.
 */
function bffBase(): string {
    const base = process.env.VOXPOP_API_BASE_URL;
    if (!base) {
        throw new Error(
            'VOXPOP_API_BASE_URL is not set — the RSC read path has no API to call. ' +
                '(core-api, the old fallback, was deleted in Stream 4 E2.)',
        );
    }
    return base;
}

type BearerTokenResolver = () => string | null | Promise<string | null>;
type ClientIpResolver = () => string | null | Promise<string | null>;

/**
 * Register how to obtain the caller's session token for upstream BFF calls.
 * Call once at server startup; the resolver itself runs per-request.
 */
export function setBearerTokenResolver(resolver: BearerTokenResolver): void {
    // Stored on the shared runtime registry, NOT in a module-level `let` — a Next
    // production build emits several copies of this module and only the registry
    // is common to all of them. See runtime-registry.ts for the full account.
    runtimeRegistry().bearerTokenResolver = resolver;
}

/**
 * Register how to obtain the incoming visitor's client IP for upstream BFF calls.
 *
 * Worker-to-Worker `fetch()` requests arrive at the BFF with Cloudflare's shared
 * egress IP (`2a06:98c0:3600::103`), collapsing every anonymous public SSR read
 * into one 60/min bucket. Forwarding the visitor's real IP alongside this
 * Worker's system-auth secret lets the BFF bucket per visitor instead.
 */
export function setClientIpResolver(resolver: ClientIpResolver): void {
    runtimeRegistry().clientIpResolver = resolver;
}

/**
 * Resolve the bearer token this request should carry upstream (raw token, no `Bearer ` prefix).
 */
export async function resolveBearerToken(): Promise<string | null> {
    const bearerTokenResolver = runtimeRegistry().bearerTokenResolver;
    if (!bearerTokenResolver) return null;
    try {
        return await bearerTokenResolver();
    } catch {
        // A request context that cannot produce a token is an anonymous read,
        // not an error. Never let credential lookup break the fetch.
        return null;
    }
}

/**
 * Resolve the incoming visitor's client IP (or null when unavailable / `'unknown'`).
 */
export async function resolveClientIp(): Promise<string | null> {
    const clientIpResolver = runtimeRegistry().clientIpResolver;
    if (!clientIpResolver) return null;
    try {
        const ip = (await clientIpResolver())?.trim();
        return ip && ip !== 'unknown' ? ip : null;
    } catch {
        return null;
    }
}

/**
 * Read the `sub` (uid) claim out of the session JWT / session cookie
 * WITHOUT verifying it. Used only to decide which endpoint to call; never for authz.
 */
export function decodeUidClaim(token: string): string | null {
    try {
        const payload = token.split('.')[1];
        if (!payload) return null;
        const json = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString(
            'utf8',
        );
        const sub = (JSON.parse(json) as { sub?: unknown }).sub;
        return typeof sub === 'string' && sub.length > 0 ? sub : null;
    } catch {
        return null;
    }
}

interface GetJsonOptions {
    allowNull?: boolean;
    nullStatuses?: number[];
}

const EnvelopeSchema = z.object({
    success: z.boolean(),
    data: z.unknown().optional(),
    error: z.unknown().optional(),
});

/**
 * Statuses that mean "the console is not available to you" rather than "an
 * error occurred": 401 (no session) and 404 (a session that is not an admin).
 */
export const ADMIN_NULL_STATUSES = [401, 404];

/**
 * A non-2xx response from the BFF, carrying the HTTP status and path.
 */
export class ServerProxyHttpError extends Error {
    readonly status: number;
    readonly path: string;

    constructor(status: number, path: string) {
        super(`serverProxy HTTP ${status} on ${path}`);
        this.name = 'ServerProxyHttpError';
        this.status = status;
        this.path = path;
    }
}

export async function getJson<S extends z.ZodTypeAny>(
    path: string,
    schema: S,
    options: GetJsonOptions = {},
): Promise<z.infer<S>> {
    // NEVER read the host from incoming request headers — SSRF / Host Header Injection vector.
    const base = bffBase();

    const [token, clientIp] = await Promise.all([resolveBearerToken(), resolveClientIp()]);
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (clientIp) {
        const systemToken = resolveSystemAuthToken(['web', 'public']);
        if (systemToken) {
            headers['x-voxpop-client-ip'] = clientIp;
            headers['x-system-auth'] = systemToken;
        }
    }

    const res = await fetch(`${base}${path}`, {
        headers,
        cache: 'no-store',
        signal: AbortSignal.timeout(15_000),
    });
    if (options.allowNull && (options.nullStatuses ?? [404]).includes(res.status)) {
        const parsed = schema.safeParse(null);
        if (!parsed.success) {
            throw new Error(`serverProxy HTTP allowNull=true on ${path} but schema rejects null: ${parsed.error.message}`);
        }
        return parsed.data;
    }
    if (!res.ok) {
        throw new ServerProxyHttpError(res.status, path);
    }
    const raw = await res.json();
    const envelope = EnvelopeSchema.safeParse(raw);
    if (!envelope.success) {
        throw new Error(`serverProxy HTTP malformed envelope on ${path}: ${envelope.error.message}`);
    }
    if (!envelope.data.success) {
        throw new Error(`serverProxy HTTP non-success body on ${path}: ${JSON.stringify(envelope.data.error ?? null)}`);
    }
    const parsed = schema.safeParse(envelope.data.data);
    if (!parsed.success) {
        throw new Error(`serverProxy HTTP invalid data on ${path}: ${parsed.error.message}`);
    }
    return parsed.data;
}

/**
 * Append numeric/string/boolean query params to a path, skipping `undefined`.
 */
export function withQuery(path: string, params: Record<string, string | number | boolean | undefined>): string {
    const qs = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) qs.set(key, String(value));
    }
    const s = qs.toString();
    return s ? `${path}?${s}` : path;
}
