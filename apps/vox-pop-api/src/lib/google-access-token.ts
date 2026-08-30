import { SignJWT, importPKCS8 } from 'jose';
import { z } from 'zod';
import { httpsUrl } from 'shared/types/records';

/**
 * Google OAuth2 access tokens from a service-account key, minted with `jose`.
 *
 * This exists because `firebase-admin` does not run on workerd and the BFF is
 * moving to a Worker (`specs/future/cloudflare-migration.md` Phase D). The one
 * Google API the BFF still legitimately calls is **FCM** — deliberately kept
 * per § 10, because native Android delivery goes through FCM no matter who
 * hosts the backend, and Cloudflare's push story is Web Push/VAPID (browsers
 * only). FCM HTTP v1 is an ordinary authenticated POST, so all the Admin SDK
 * was providing here was this: a signed assertion exchanged for a bearer token.
 *
 * `jose` is already a dependency (it verifies our own session JWTs) and is
 * WebCrypto-based, so it works unchanged on Node and workerd. Nothing else in
 * the Admin SDK's credential machinery is needed.
 *
 * ## The flow
 *
 * RFC 7523 two-legged OAuth: sign a short-lived JWT with the service account's
 * private key, asserting the scope we want, and POST it to Google's token
 * endpoint in exchange for a bearer token. No refresh token, no user consent,
 * no metadata server — which also means this works identically in local dev,
 * on Cloud Run, and on Workers, with the key as the only input.
 */

/**
 * Only the four fields we actually use. Service-account JSON carries a dozen
 * more; validating the whole document would reject a perfectly good key the day
 * Google adds a field.
 *
 * `project_id` is here rather than in a separate env var because the FCM
 * endpoint is project-scoped and the key already names its project — a second
 * source for the same fact is a second thing that can disagree.
 */
const ServiceAccountSchema = z.object({
    client_email: z.string().min(1),
    private_key: z.string().min(1),
    project_id: z.string().min(1),
    token_uri: httpsUrl().default('https://oauth2.googleapis.com/token'),
});

export type ServiceAccount = z.infer<typeof ServiceAccountSchema>;

/** Thrown when a Google-authenticated call is made and no key is configured. */
export class ServiceAccountNotConfiguredError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ServiceAccountNotConfiguredError';
    }
}

/**
 * Read and validate `ADMIN_SERVICE_ACCOUNT_JSON`.
 *
 * Read at call time, never at module scope — same rule as `lib/neon.ts` and the
 * old `lib/firebase-admin.ts`, and for the same reason: every route pulls in
 * this graph, so a module-scope throw would take the whole service down on boot
 * over a capability most requests never touch.
 *
 * Errors never quote the value. This document contains a private key, and both
 * Zod's default message and a raw `JSON.parse` failure would put fragments of
 * it in the logs.
 */
export function readServiceAccount(): ServiceAccount {
    const raw = process.env.ADMIN_SERVICE_ACCOUNT_JSON;
    if (!raw) {
        throw new ServiceAccountNotConfiguredError(
            'ADMIN_SERVICE_ACCOUNT_JSON is not set. Google-authenticated calls (FCM) need it ' +
                '(Secret Manager on Cloud Run, `wrangler secret put` on Workers).',
        );
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new ServiceAccountNotConfiguredError(
            'ADMIN_SERVICE_ACCOUNT_JSON is not valid JSON (the value is not quoted here — it is a private key).',
        );
    }

    const result = ServiceAccountSchema.safeParse(parsed);
    if (!result.success) {
        throw new ServiceAccountNotConfiguredError(
            `ADMIN_SERVICE_ACCOUNT_JSON is missing required fields: ${result.error.issues
                .map((i) => i.path.join('.'))
                .join(', ')}`,
        );
    }
    return result.data;
}

interface CachedToken {
    token: string;
    /** Epoch ms after which the token must not be reused. */
    expiresAt: number;
}

/**
 * One cache entry per scope. Keyed rather than a single slot because a second
 * scope would otherwise silently evict the first on every alternating call.
 */
const cache = new Map<string, CachedToken>();

/**
 * In-flight mints, so a burst of concurrent callers performs one token exchange
 * rather than one each. `notifyNewReply` fans out over a user's device tokens,
 * which is exactly that shape.
 */
const inFlight = new Map<string, Promise<string>>();

/**
 * Refresh this long before expiry. Google issues ~1h tokens; a minute of slack
 * covers clock skew and the request the token is about to be used for.
 */
const EXPIRY_SLACK_MS = 60_000;

/** Test seam — drop cached tokens so a suite can assert on the mint itself. */
export function resetAccessTokenCache(): void {
    cache.clear();
    inFlight.clear();
}

/**
 * A bearer token for `scope`, minted from the service-account key and cached
 * until shortly before it expires.
 */
export async function getGoogleAccessToken(scope: string): Promise<string> {
    const cached = cache.get(scope);
    if (cached && cached.expiresAt > Date.now()) return cached.token;

    const pending = inFlight.get(scope);
    if (pending) return pending;

    const mint = mintAccessToken(scope).finally(() => inFlight.delete(scope));
    inFlight.set(scope, mint);
    return mint;
}

const TokenResponseSchema = z.object({
    access_token: z.string().min(1),
    expires_in: z.number().positive(),
});

async function mintAccessToken(scope: string): Promise<string> {
    const account = readServiceAccount();

    // Service-account JSON normally carries the PEM with real newlines already
    // decoded by JSON.parse. It survives a round trip through some secret
    // stores with the escapes intact, though, and `importPKCS8` rejects that
    // with an opaque error — so normalize rather than trust.
    const pem = account.private_key.includes('\\n')
        ? account.private_key.replace(/\\n/g, '\n')
        : account.private_key;

    const key = await importPKCS8(pem, 'RS256');
    const now = Math.floor(Date.now() / 1000);

    const assertion = await new SignJWT({ scope })
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer(account.client_email)
        .setSubject(account.client_email)
        .setAudience(account.token_uri)
        .setIssuedAt(now)
        .setExpirationTime(now + 3600)
        .sign(key);

    const response = await fetch(account.token_uri, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion,
        }),
    });

    if (!response.ok) {
        // Google's token endpoint answers with `{error, error_description}` and
        // never echoes the assertion, so this body is safe to surface.
        throw new Error(
            `Google token exchange failed (${response.status}): ${await response.text()}`,
        );
    }

    const body = TokenResponseSchema.safeParse(await response.json());
    if (!body.success) {
        throw new Error('Google token exchange returned an unexpected body shape');
    }

    cache.set(scope, {
        token: body.data.access_token,
        expiresAt: Date.now() + body.data.expires_in * 1000 - EXPIRY_SLACK_MS,
    });

    return body.data.access_token;
}
