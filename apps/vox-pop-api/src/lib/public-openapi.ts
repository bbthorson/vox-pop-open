import { codesForStatus, type ErrorCode } from './error-codes.js';

/**
 * Derive the PUBLIC OpenAPI document from the full one.
 *
 * ── The rule ────────────────────────────────────────────────────────
 * An operation is public iff its auth middleware accepts the `api` audience,
 * plus anonymous operations explicitly flagged `x-voxpop-public: true` (the
 * entry points a caller needs before it holds a token). Both facts are emitted
 * on every operation by `createAppRoute` (`./openapi-route.ts`), from the same
 * `requireAuth({ audiences })` declaration that enforces access — so the
 * public docs cannot drift from authorization. See
 * `specs/drafts/public-api-spec.md`, step 2.
 *
 * Everything else is presentation: a public `info`, the production server
 * only, the tags and components the kept operations actually use, each
 * operation's `x-voxpop-public-description` in place of its internal one,
 * `error.code` typed as an enum of the codes the operation declares
 * (`x-voxpop-error-codes`, per response status), and no `x-voxpop-*`
 * bookkeeping keys.
 *
 * Pure, so `openapi-contract.test.ts` can assert on the exact document
 * `scripts/emit-openapi.ts` writes to `openapi.public.json`.
 */

/**
 * The public contract's metadata.
 *
 * `version` is the ONLY place the public contract version exists, and it is
 * its own axis. It tracks the shape of `openapi.public.json` and nothing else:
 * it is separate from the internal document's `OPENAPI_INFO.info.version`
 * (`../app.ts`, which carries no stability promise) and from any
 * `package.json` version. The numbers may differ; do not "fix" that.
 *
 * Bump it in the same change as any diff to `openapi.public.json` — pre-1.0,
 * breaking or meaning-only → minor, additive or clarification → patch — and
 * add a `CHANGELOG.public.md` entry. CI fails a public diff without a bump
 * (`scripts/check-public-api-version.mjs`). Policy: `docs/api-versioning.md`.
 */
export const PUBLIC_OPENAPI_INFO = {
    title: 'Vox Pop API',
    version: '0.1.0',
    description: [
        'Programmatic access to your Vox Pop account.',
        '',
        'Create a personal API key in Settings, exchange it at `POST /api/v1/auth/token`',
        'for a short-lived access token, and send that token as `Authorization: Bearer <token>`.',
        '',
        'Every response uses the envelope `{ success, data }` on success and',
        '`{ success, error, requestId }` on failure.',
        '',
        '**Preview.** This surface is pre-1.0 and may change between minor versions.',
    ].join('\n'),
};

/** Only production is a host an outside caller can reach. */
const PUBLIC_SERVERS = [{ url: 'https://api.voxpop.audio', description: 'Production' }];

/**
 * The internal `bearerAuth` description talks about `serverProxy` and session
 * cookies, which mean nothing to a partner. Same scheme, the caller's view.
 */
const PUBLIC_BEARER_DESCRIPTION =
    'The `accessToken` returned by `POST /api/v1/auth/token`. Valid for 15 minutes; exchange the key again when it expires.';

const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);

type Json = unknown;
type Doc = Record<string, Json>;
type Operation = Record<string, Json>;

/** True when an operation belongs in the public document. */
export function isPublicOperation(op: Operation): boolean {
    const audiences = op['x-voxpop-audiences'];
    if (!Array.isArray(audiences)) return false;
    if (audiences.includes('api')) return true;
    return audiences.includes('anonymous') && op['x-voxpop-public'] === true;
}

/**
 * The partner-facing form of one operation: the public description swapped
 * in, and every JSON error response's `error.code` narrowed to the declared
 * codes for that status. Schemas are copied, never shared with `full`.
 */
function publicOperation(op: Operation): Operation {
    const out: Operation = { ...op };
    const publicDescription = op['x-voxpop-public-description'];
    if (typeof publicDescription === 'string') out.description = publicDescription;

    const codes = op['x-voxpop-error-codes'] as ErrorCode[] | undefined;
    const responses = op.responses as Record<string, Record<string, Json>> | undefined;
    if (!codes || !responses) return out;

    const typed: Record<string, Json> = {};
    for (const [status, response] of Object.entries(responses)) {
        const forStatus = codesForStatus(codes, Number(status));
        const media = (response.content as Record<string, Record<string, Json>> | undefined)?.['application/json'];
        if (Number(status) < 400 || !media || forStatus.length === 0) {
            typed[status] = response;
            continue;
        }
        const schema = structuredClone(media.schema) as {
            properties?: { error?: { properties?: Record<string, Json> } };
        };
        const errorProps = schema.properties?.error?.properties;
        if (errorProps) errorProps.code = { type: 'string', enum: forStatus };
        typed[status] = {
            ...response,
            content: { ...(response.content as object), 'application/json': { ...media, schema } },
        };
    }
    out.responses = typed;
    return out;
}

/** Deep copy with every `x-voxpop-*` key removed, at any depth. */
function stripInternalExtensions(value: Json): Json {
    if (Array.isArray(value)) return value.map(stripInternalExtensions);
    if (value && typeof value === 'object') {
        const out: Record<string, Json> = {};
        for (const [k, v] of Object.entries(value)) {
            if (k.startsWith('x-voxpop-')) continue;
            out[k] = stripInternalExtensions(v);
        }
        return out;
    }
    return value;
}

/** Collect every local `$ref` target (`#/components/<type>/<name>`) under `value`. */
function collectRefs(value: Json, into: Set<string>): void {
    if (Array.isArray(value)) {
        for (const v of value) collectRefs(v, into);
        return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [k, v] of Object.entries(value)) {
        if (k === '$ref' && typeof v === 'string' && v.startsWith('#/components/')) into.add(v);
        else collectRefs(v, into);
    }
}

/** Security scheme names named by a list of security requirements. */
function schemeNames(security: Json): string[] {
    if (!Array.isArray(security)) return [];
    return security.flatMap((req) => (req && typeof req === 'object' ? Object.keys(req) : []));
}

/**
 * Build the public document from the full one. Does not mutate `full`.
 */
export function buildPublicOpenApi(full: Doc): Doc {
    const fullPaths = (full.paths ?? {}) as Record<string, Record<string, Json>>;

    // 1. Keep the public operations. A path item's non-operation keys (shared
    //    `parameters`, `summary`) travel with it only when an operation does.
    const paths: Record<string, Record<string, Json>> = {};
    for (const [path, item] of Object.entries(fullPaths)) {
        const kept: Record<string, Json> = {};
        let any = false;
        for (const [key, value] of Object.entries(item)) {
            if (!HTTP_METHODS.has(key)) {
                kept[key] = value;
                continue;
            }
            if (isPublicOperation(value as Operation)) {
                kept[key] = publicOperation(value as Operation);
                any = true;
            }
        }
        if (any) paths[path] = kept;
    }

    const operations = Object.values(paths).flatMap((item) =>
        Object.entries(item)
            .filter(([k]) => HTTP_METHODS.has(k))
            .map(([, op]) => op as Operation),
    );

    // 2. Tags in use, in the order the full document declares them.
    const usedTags = new Set(operations.flatMap((op) => (op.tags as string[] | undefined) ?? []));
    const tags = ((full.tags ?? []) as { name: string }[]).filter((t) => usedTags.has(t.name));

    // 3. Components reachable from the kept operations, following `$ref`s
    //    transitively (a schema can reference another schema).
    const components = (full.components ?? {}) as Record<string, Record<string, Json>>;
    const reached = new Set<string>();
    const queue: string[] = [];
    const seed = new Set<string>();
    collectRefs(paths, seed);
    for (const ref of seed) queue.push(ref);
    while (queue.length) {
        const ref = queue.pop()!;
        if (reached.has(ref)) continue;
        reached.add(ref);
        const [, , type, name] = ref.split('/');
        const target = components[type]?.[name];
        if (target === undefined) continue;
        const next = new Set<string>();
        collectRefs(target, next);
        for (const r of next) if (!reached.has(r)) queue.push(r);
    }

    // Security schemes are referenced by name, not `$ref`.
    const docSecurity = full.security;
    const usedSchemes = new Set([
        ...schemeNames(docSecurity),
        ...operations.flatMap((op) => schemeNames(op.security)),
    ]);

    const prunedComponents: Record<string, Record<string, Json>> = {};
    for (const [type, entries] of Object.entries(components)) {
        const kept: Record<string, Json> = {};
        for (const [name, value] of Object.entries(entries)) {
            const keep =
                type === 'securitySchemes'
                    ? usedSchemes.has(name)
                    : reached.has(`#/components/${type}/${name}`);
            if (!keep) continue;
            kept[name] =
                type === 'securitySchemes' && name === 'bearerAuth'
                    ? { ...(value as object), description: PUBLIC_BEARER_DESCRIPTION }
                    : value;
        }
        if (Object.keys(kept).length) prunedComponents[type] = kept;
    }

    const out: Doc = {
        openapi: full.openapi,
        info: PUBLIC_OPENAPI_INFO,
        servers: PUBLIC_SERVERS,
        ...(docSecurity !== undefined ? { security: docSecurity } : {}),
        tags,
        paths,
        ...(Object.keys(prunedComponents).length ? { components: prunedComponents } : {}),
    };
    return stripInternalExtensions(out) as Doc;
}
