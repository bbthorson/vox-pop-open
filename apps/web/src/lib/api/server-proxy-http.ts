import 'server-only';
import { cache } from 'react';
import { headers } from 'next/headers';
import { z } from 'zod';
import { HandleResolutionSchema, PromptViewSchema, UserProfileDataSchema } from 'shared/types';
import { APP_CONFIG } from '@/config/app';
import type { InprocessImpl } from './server-proxy-inprocess';

/**
 * HTTP transport for `serverProxy`. Each method here calls the `/api/v1/*`
 * parity endpoint (built in Phase 3.0) instead of the in-process service.
 * Same-origin fetch forwards the session cookie via the `Cookie:` header so
 * authenticated endpoints pick up the same session the RSC render has.
 *
 * Not every method is ported yet — this object is `Partial<InprocessImpl>`
 * shaped. The router in [server-proxy.ts](./server-proxy.ts) falls back to
 * the in-process impl for un-ported methods, so the HTTP transport can roll
 * out one method at a time behind the `SERVER_PROXY_TRANSPORT=http` flag.
 *
 * Template for porting a new method:
 * 1. Confirm the parity endpoint exists under `/api/v1/*` and returns
 *    `{ success: true, data: <exact shape the serverProxy method returns> }`.
 * 2. Make sure a shared Zod schema exists for the return payload (see
 *    `packages/shared/types/views.ts` for the Handle/UserProfileData
 *    template). If not, add one — the inner `data` is schema-validated, not
 *    cast, so every ported method owns a runtime schema.
 * 3. Check how the endpoint signals "not found". Two patterns are in play:
 *    a. 200 with `{ success: true, data: null }` — pass `Schema.nullable()`.
 *    b. 404 with `{ success: false, error: '...' }` — pass `Schema.nullable()`
 *       AND `{ allowNull: true }`; the option maps 404 back to `null` so the
 *       return shape matches the in-process impl.
 * 4. Add an entry to `httpImpl` calling `getJson(path, schema, options?)`.
 *    Wrap in `cache()` if the original method is `getCached*`
 *    (request-scoped dedup).
 * 5. Add a unit test in `server-proxy-http.test.ts`.
 * 6. Verify both flag states in preview — see `specs/decoupling-migration.md
 *    § Phase 3.1 step 2`.
 */

interface GetJsonOptions {
    /**
     * If true, a 404 response maps to `null` instead of throwing. Use for
     * endpoints whose route handler returns 404 on not-found but whose
     * in-process counterpart returns `null` — e.g. `/users/[handle]/profile`.
     */
    allowNull?: boolean;
}

/**
 * Runtime-validated envelope shape all `/api/v1/*` parity endpoints use.
 * The envelope is deliberately agnostic about `data`'s shape — callers of
 * `getJson` supply a Zod schema for the payload so envelope drift and
 * payload drift are both caught at the transport layer.
 */
const EnvelopeSchema = z.object({
    success: z.boolean(),
    data: z.unknown().optional(),
    error: z.unknown().optional(),
});

// `S extends z.ZodTypeAny` (rather than `z.ZodType<T>`) matters: schemas with
// `.default()` or `.transform()` have input != output types, which breaks the
// invariant `Input = Output = T` that `z.ZodType<T>` imposes. Letting the
// caller pass any Zod schema and inferring the output from it keeps the
// validation contract intact without wedging the callsite.
async function getJson<S extends z.ZodTypeAny>(
    path: string,
    schema: S,
    options: GetJsonOptions = {},
): Promise<z.infer<S>> {
    // Base URL is read from `APP_CONFIG.BASE_URL` (backed by
    // `NEXT_PUBLIC_BASE_URL`) — a controlled config value, NEVER from
    // incoming request headers. Reading the host from `Host` /
    // `X-Forwarded-Host` would let an attacker spoof the destination and
    // exfiltrate forwarded session cookies (SSRF / Host Header Injection).
    // The in-process Next.js server is always reachable at the canonical
    // public URL on Firebase App Hosting; self-hosters set this to their
    // own deployment's URL.
    const base = APP_CONFIG.BASE_URL;
    const h = await headers();
    const cookie = h.get('cookie');
    const res = await fetch(`${base}${path}`, {
        headers: cookie ? { cookie } : {},
        // Rely on React `cache()` at each method for per-render dedup.
        // `no-store` avoids Next's Data Cache layering another cache on top.
        cache: 'no-store',
    });
    if (res.status === 404 && options.allowNull) {
        // Run the caller's schema against `null` so `allowNull` is only
        // honored when the schema actually accepts null. A developer who
        // passes `allowNull: true` with a non-nullable schema (e.g.
        // `z.string()`) gets a clear error here instead of a runtime null
        // leaking past a type that forbids it downstream.
        const parsed = schema.safeParse(null);
        if (!parsed.success) {
            throw new Error(`serverProxy HTTP allowNull=true on ${path} but schema rejects null: ${parsed.error.message}`);
        }
        return parsed.data;
    }
    if (!res.ok) {
        throw new Error(`serverProxy HTTP ${res.status} on ${path}`);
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

type ResolveHandleResult = Awaited<ReturnType<InprocessImpl['feeds']['getCachedHandleResolution']>>;
type UserProfileDataResult = Awaited<ReturnType<InprocessImpl['feeds']['getCachedUserProfileData']>>;
type PromptDataResult = Awaited<ReturnType<InprocessImpl['prompts']['getCachedPromptData']>>;

/**
 * HTTP-backed serverProxy methods. Shape is a partial of `InprocessImpl` —
 * only methods actually ported to HTTP are present. The router treats
 * missing entries as "fall back to in-process".
 */
export type PartialHttpImpl = {
    [K in keyof InprocessImpl]?: Partial<InprocessImpl[K]>;
};

export const httpImpl: PartialHttpImpl = {
    feeds: {
        getCachedHandleResolution: cache(async (handle: string): Promise<ResolveHandleResult> => {
            return getJson(
                `/api/v1/resolve/${encodeURIComponent(handle)}`,
                HandleResolutionSchema.nullable(),
            );
        }),
        getCachedUserProfileData: cache(async (handle: string): Promise<UserProfileDataResult> => {
            // Endpoint returns 404 on not-found; in-process counterpart returns null.
            return getJson(
                `/api/v1/users/${encodeURIComponent(handle)}/profile`,
                UserProfileDataSchema.nullable(),
                { allowNull: true },
            );
        }),
    },
    prompts: {
        getCachedPromptData: cache(async (promptId: string): Promise<PromptDataResult> => {
            // Endpoint returns 404 on not-found AND on non-live prompts for
            // non-owners; in-process counterpart returns null for not-found.
            // Using the widest PromptViewSchema because it accepts both the
            // owner response (full view) and the non-owner response
            // (PromptViewPublic — narrower, but all owner-only fields are
            // optional in the wider schema so it parses fine).
            return getJson(
                `/api/v1/prompts/${encodeURIComponent(promptId)}`,
                PromptViewSchema.nullable(),
                { allowNull: true },
            );
        }),
    },
};
