import { AwsClient } from 'aws4fetch';
import { z } from 'zod';

/**
 * Cloudflare R2 bootstrap for the Vox Pop BFF (`@vox-pop/api`).
 *
 * Deliberately the same shape as the Postgres bootstrap (`lib/neon.ts`): lazy,
 * memoized, configuration read from the environment at *call* time so an
 * unconfigured deployment still boots.
 *
 * ## Why the S3 API and not a Worker binding
 *
 * A Worker R2 binding is faster to write and needs no credentials — but it is
 * reachable only through the request's `env`, and the stores that need it are
 * module-scope singletons in `lib/ports/bindings.ts`. Wiring a binding through
 * would put a workerd-shaped seam into every consumer of that file, and would
 * leave the Node entry (`src/index.ts`) — which is the rollback path for the
 * whole of Phase D's soak — with no implementation at all.
 *
 * The S3 API is plain `fetch` plus a SigV4 signature, so one code path serves
 * both runtimes and `wrangler dev`, Cloud Run, and a laptop all behave the
 * same. `aws4fetch` does the signing: zero dependencies, ~5KB, a `worker`
 * export condition, and WebCrypto rather than `node:crypto`.
 *
 * Requests from a Worker to R2 over this endpoint stay inside Cloudflare's
 * network, so choosing the API over the binding costs no egress.
 *
 * ## Credentials
 *
 * An R2 API token (Account → R2 → Manage API tokens), scoped to *Object Read &
 * Write* on this account's buckets. Three values, all set the same way
 * `DATABASE_URL` is — Secret Manager on Cloud Run, `wrangler secret put` on
 * Workers — and, like it, with no `.env` scaffold in the repo.
 */

const ConfigSchema = z.object({
    accountId: z.string().trim().min(1, 'R2_ACCOUNT_ID is set but empty'),
    accessKeyId: z.string().trim().min(1, 'R2_ACCESS_KEY_ID is set but empty'),
    secretAccessKey: z.string().trim().min(1, 'R2_SECRET_ACCESS_KEY is set but empty'),
});

/** Thrown when an R2-backed store is used and the service is not configured for one. */
export class R2NotConfiguredError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'R2NotConfiguredError';
    }
}

interface R2Config {
    accountId: string;
    accessKeyId: string;
    secretAccessKey: string;
}

/** The three environment variables, paired with the field each one fills. */
const CONFIG_ENV = [
    ['accountId', 'R2_ACCOUNT_ID'],
    ['accessKeyId', 'R2_ACCESS_KEY_ID'],
    ['secretAccessKey', 'R2_SECRET_ACCESS_KEY'],
] as const;

function readConfig(): R2Config {
    const missing = CONFIG_ENV.filter(([, name]) => process.env[name] === undefined).map(([, name]) => name);
    if (missing.length > 0) {
        throw new R2NotConfiguredError(
            `R2 is not configured — missing ${missing.join(', ')}. Set them in Secret Manager ` +
                '(Cloud Run) or via `wrangler secret put` (Workers). See lib/r2.ts.',
        );
    }

    const parsed = ConfigSchema.safeParse({
        accountId: process.env.R2_ACCOUNT_ID,
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    });
    if (!parsed.success) {
        // Report which value is wrong, never the value — `secretAccessKey` is a
        // credential and Zod's default message would quote it into the logs.
        throw new R2NotConfiguredError(
            `R2 configuration is invalid: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
        );
    }
    return parsed.data;
}

let client: AwsClient | undefined;
let clientKey: string | undefined;

/** True when every R2 credential is present. Mirrors `isNeonConfigured()`. */
export function isR2Configured(): boolean {
    return Boolean(
        process.env.R2_ACCOUNT_ID &&
            process.env.R2_ACCESS_KEY_ID &&
            process.env.R2_SECRET_ACCESS_KEY,
    );
}

/** Test seam — drop the memoized client so a suite can change the environment. */
export function resetR2Client(): void {
    client = undefined;
    clientKey = undefined;
}

/**
 * A SigV4-signing `fetch` for R2.
 *
 * Memoized on the credentials rather than unconditionally, so a key rotated in
 * the environment takes effect without a redeploy — the same property
 * `reply-scorer.ts` preserves by constructing its client per call, at a
 * fraction of the cost.
 *
 * `region: 'auto'` is R2's required signing region. It is not a placeholder:
 * signing against `us-east-1` produces a valid-looking request that R2 rejects
 * with `SignatureDoesNotMatch`.
 */
export function getR2Client(): AwsClient {
    const config = readConfig();
    const key = `${config.accountId}:${config.accessKeyId}:${config.secretAccessKey}`;
    if (client && clientKey === key) return client;

    client = new AwsClient({
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        service: 's3',
        region: 'auto',
        // `retries` is set EXPLICITLY because aws4fetch's default is 10, and it
        // retries every 5xx and 429 with exponential backoff off `initRetryMs`
        // (50ms). The tenth sleep alone is up to 25s; a sustained R2 outage
        // would park a request here for the better part of a minute while a
        // visitor waits on an upload, and would burn ten of the Worker's
        // subrequests doing it. Two retries covers the transient blip this is
        // actually for; anything past that is an outage the caller should hear
        // about promptly rather than absorb.
        retries: 2,
    });
    clientKey = key;
    return client;
}

/**
 * The S3-API URL for one object.
 *
 * Each path segment is encoded separately: `encodeURIComponent` on the whole
 * key would escape the `/` separators and address a single object whose name
 * contains slashes, which is not the same object. SigV4 signs the encoded path,
 * so a mismatch here fails the signature rather than 404ing — a confusing way
 * to discover an encoding bug.
 */
export function r2BucketUrl(bucket: string): string {
    const { accountId } = readConfig();
    return `https://${accountId}.r2.cloudflarestorage.com/${bucket}`;
}

/** The S3-API URL of one object. Segment-wise encoding, so `/` stays a separator. */
export function r2ObjectUrl(bucket: string, key: string): string {
    const { accountId } = readConfig();
    const encoded = key.split('/').map(encodeURIComponent).join('/');
    return `https://${accountId}.r2.cloudflarestorage.com/${bucket}/${encoded}`;
}
