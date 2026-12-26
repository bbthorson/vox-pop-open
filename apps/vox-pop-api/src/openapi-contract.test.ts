import { describe, it, expect } from 'vitest';
import { app, OPENAPI_INFO } from './app.js';
import { buildPublicOpenApi, isPublicOperation, PUBLIC_OPENAPI_INFO } from './lib/public-openapi.js';
import { ERROR_CODES, isErrorCode } from './lib/error-codes.js';
import { ProfileViewPublic, PromptViewPublic } from './lib/public-views.js';

/**
 * Invariants on the emitted OpenAPI document.
 *
 * ── Why a test and not just the lint rule ───────────────────────────
 * `vox-pop/use-create-app-route` enforces that route declarations go through
 * the helper. It cannot check what the helper *produced* — a route can use
 * `createAppRoute` and still explicitly override a derived response with
 * something wrong, and lint can't see the assembled document at all.
 *
 * These assertions run against the real emitted spec, so they catch the drift
 * class the 2026-07-28 audit found: middleware-produced failure modes
 * (401/429/500) that no declaration mentioned, because they short-circuit
 * before the handler the compiler type-checks.
 */

interface Operation {
    operationId?: string;
    responses?: Record<
        string,
        {
            description?: string;
            content?: Record<string, { example?: unknown; schema?: { properties?: Record<string, unknown> } }>;
        }
    >;
    security?: unknown[];
    tags?: string[];
    summary?: string;
    description?: string;
    'x-voxpop-audiences'?: string[];
    'x-voxpop-public'?: boolean;
    'x-voxpop-public-description'?: string;
    'x-voxpop-error-codes'?: string[];
}

/**
 * Words that mean something only to a maintainer: our services and vendors,
 * repo paths, client internals and UI page names. A partner reading the public
 * reference should meet none of them. Matched against the whole public
 * operation, so response and parameter descriptions count too.
 */
const INTERNAL_VOCABULARY: RegExp[] = [
    /\bBFF\b/,
    /antiphony/i,
    /dashboard/i,
    /\bapps\//,
    /\bspecs\//,
    /\bpackages\//,
    /serverProxy/,
    /\bSettings\b/,
    /firestore|firebase/i,
    /twilio/i,
    /\bneon\b|postgres/i,
    /\bR2\b/,
    /cloudflare|workerd/i,
    /handler note/i,
];

function fullDocument(): Record<string, unknown> & { paths: Record<string, Record<string, Operation>> } {
    const instance = app() as unknown as {
        getOpenAPI31Document: (c: typeof OPENAPI_INFO) => Record<string, unknown> & {
            paths: Record<string, Record<string, Operation>>;
        };
    };
    return instance.getOpenAPI31Document(OPENAPI_INFO);
}

function operations(doc = fullDocument()): { path: string; method: string; op: Operation }[] {
    const out: { path: string; method: string; op: Operation }[] = [];
    for (const [path, item] of Object.entries(doc.paths ?? {})) {
        for (const [method, op] of Object.entries(item)) out.push({ path, method, op });
    }
    return out;
}

const label = (o: { path: string; method: string }) => `${o.method.toUpperCase()} ${o.path}`;

describe('OpenAPI contract', () => {
    it('emits a non-trivial document', () => {
        expect(operations().length).toBeGreaterThan(40);
    });

    it('declares 500 on every operation — onError can produce one anywhere', () => {
        const missing = operations().filter((o) => !o.op.responses?.['500']).map(label);
        expect(missing).toEqual([]);
    });

    it('declares 429 on every operation — every route carries rateLimit()', () => {
        const missing = operations().filter((o) => !o.op.responses?.['429']).map(label);
        expect(missing).toEqual([]);
    });

    /**
     * `createAppRoute` writes `x-voxpop-audiences` onto the route config, and
     * relies on zod-to-openapi's `generatePath` spreading unknown route keys
     * onto the operation object. Nothing in the library's types promises that,
     * so pin it: if an upgrade starts dropping `x-` keys, this fails loudly
     * instead of the public spec quietly emptying out.
     */
    it('carries x-voxpop-audiences through to every operation', () => {
        const missing = operations()
            .filter((o) => !Array.isArray(o.op['x-voxpop-audiences']) || o.op['x-voxpop-audiences'].length === 0)
            .map(label);
        expect(missing).toEqual([]);
    });

    /**
     * `security` and the 401 are both derived from the auth tag that produced
     * the audiences, so they must agree with it on every operation:
     *
     *   - anonymous (no auth middleware) → `security: []`
     *   - `optionalAuth()`               → `[{}, { bearerAuth: [] }]`
     *   - `requireAuth()`                → `[{ bearerAuth: [] }]`, and a 401
     *
     * A 401 on a non-required route is allowed — `exchangeApiKey` 401s an
     * unknown key, and `getPrompt` passes an upstream 401 through — but a
     * required route without one would mean the derivation broke.
     */
    it('derives security from the auth middleware', () => {
        const BEARER = [{ bearerAuth: [] }];
        const OPTIONAL = [{}, { bearerAuth: [] }];
        const bad: string[] = [];
        for (const o of operations()) {
            const audiences = o.op['x-voxpop-audiences'] ?? [];
            const security = JSON.stringify(o.op.security);
            if (audiences.includes('anonymous')) {
                if (audiences.length !== 1) bad.push(`${label(o)}: anonymous mixed with ${audiences.join(',')}`);
                if (security !== '[]') bad.push(`${label(o)}: anonymous but security ${security}`);
            } else if (security === JSON.stringify(BEARER)) {
                if (!o.op.responses?.['401']) bad.push(`${label(o)}: requireAuth() but no 401`);
            } else if (security !== JSON.stringify(OPTIONAL)) {
                bad.push(`${label(o)}: unexpected security ${security}`);
            }
        }
        expect(bad).toEqual([]);
    });

    /**
     * Everything reachable with NO credential, read off the derivation rather
     * than inferred from a missing 401. A new entry means a route was declared
     * anonymous (`security: []`, no auth middleware) or optional — review
     * whether it should have been authenticated.
     */
    it('admits credential-free callers only on the known routes', () => {
        const byAccess = (want: (o: Operation) => boolean) =>
            operations()
                .filter((o) => want(o.op))
                .map(label)
                .sort();
        const isAnonymous = (op: Operation) => op['x-voxpop-audiences']?.includes('anonymous') === true;
        const isOptional = (op: Operation) =>
            JSON.stringify(op.security) === JSON.stringify([{}, { bearerAuth: [] }]);

        expect(byAccess(isAnonymous)).toEqual([
            // No bearer, but NOT unauthenticated — the path token is the
            // credential, because an `<a href>` and an OS download manager can
            // carry one and cannot carry a bearer. Scoped to one reply, five-minute
            // TTL, and the route re-checks ownership. See rest/media.ts.
            'GET /api/v1/media/{token}',
            // the anonymous public org page
            'GET /api/v1/organizations/slug/{slug}/profile',
            // who a private prompt is from, for the page its link opens
            'GET /api/v1/private-prompts/link/{token}',
            // public identity surface (Stance A)
            'GET /api/v1/resolve/{handle}',
            'GET /api/v1/users/handles',
            'GET /api/v1/users/{handle}',
            // the off-site embed has no actor yet
            'POST /api/v1/audio/upload-pending',
            // Sign-in, session refresh/revoke, and key exchange: the caller has
            // no bearer session (or presents the refresh token / phone code /
            // AT Protocol handoff code / API key in the body as its credential).
            'POST /api/v1/auth/atproto/responder',
            'POST /api/v1/auth/otp/verify',
            'POST /api/v1/auth/session/refresh',
            'POST /api/v1/auth/session/revoke',
            'POST /api/v1/auth/token',
            // Per-webhook bearer token (`vpwh_…`), not a user session JWT.
            'POST /api/v1/ingest/{id}',
            // the reach beacon counts anonymous responders, who are the
            // majority of the people it exists to count
            'POST /api/v1/reach',
            // content reports are anonymous on purpose: whoever can see a
            // prompt can report it, and no reporter identity is kept
            // (docs/moderation.md)
            'POST /api/v1/reports',
        ]);

        // optionalAuth — public pages that are owner-aware when a bearer is sent
        expect(byAccess(isOptional)).toEqual([
            'GET /api/v1/organizations/slug/{slug}',
            'GET /api/v1/prompts/by-author/{authorId}',
            'GET /api/v1/prompts/{postId}',
            // anonymous responders, plus a signed-in creator linking a number,
            // who skips the bot check
            'POST /api/v1/auth/otp/send',
        ]);
    });

    /**
     * `x-voxpop-public` admits a call that takes no credential to the public
     * spec: an anonymous route, or the anonymous branch of an `optionalAuth()`
     * one. A `requireAuth()` route must get in through its audience instead, so
     * the flag on one would be a second, drifting declaration. Also enforced at
     * module load by `createAppRoute`; this checks the emitted result.
     */
    it('flags x-voxpop-public only on routes that admit anonymous callers', () => {
        const flagged = operations().filter((o) => o.op['x-voxpop-public'] !== undefined);
        const admitsAnonymous = (op: Operation) =>
            JSON.stringify(op.security) === '[]' || JSON.stringify(op.security) === JSON.stringify([{}, { bearerAuth: [] }]);
        expect(flagged.filter((o) => !admitsAnonymous(o.op)).map(label)).toEqual([]);
        expect(flagged.map((o) => o.op.operationId).sort()).toEqual([
            'exchangeApiKey',
            // The embed widget's three calls (apps/embed + brand-ui's ReplyDot).
            // `embed-public-surface.test.ts` fails if the embed calls a path
            // missing from the public document.
            'getPrompt',
            'getPublicProfile',
            'ingestInboundWebhookAudio',
            'streamReplyDownload',
            'uploadPendingAudio',
        ]);
    });

    it('keeps every response enveloped', () => {
        const bad: string[] = [];
        for (const o of operations()) {
            for (const [code, res] of Object.entries(o.op.responses ?? {})) {
                const schema = (
                    res as { content?: Record<string, { schema?: { properties?: object } }> }
                ).content?.['application/json']?.schema;
                if (!schema) continue;
                const keys = Object.keys(schema.properties ?? {});
                const ok = code.startsWith('2')
                    ? keys.includes('success') && keys.includes('data')
                    : keys.includes('success') && keys.includes('error');
                if (!ok) bad.push(`${label(o)} → ${code}`);
            }
        }
        expect(bad).toEqual([]);
    });

    /**
     * Every tag a route uses is declared in `OPENAPI_INFO.tags`, and every
     * declared tag is used. An undeclared tag renders unordered and without a
     * description at the end of the nav; a declared-but-unused one renders as
     * an empty group. Both went unnoticed until this check existed.
     */
    it('declares exactly the tags the routes use', () => {
        const declared = new Set(OPENAPI_INFO.tags.map((t) => t.name));
        const used = new Set(operations().flatMap((o) => o.op.tags ?? []));
        expect([...used].filter((t) => !declared.has(t)).sort()).toEqual([]);
        expect([...declared].filter((t) => !used.has(t)).sort()).toEqual([]);
    });

    it('documents every operation with a tag and a summary', () => {
        const undocumented = operations()
            .filter((o) => !o.op.tags?.length || !o.op.summary)
            .map(label);
        expect(undocumented).toEqual([]);
    });

    /**
     * `operationId` becomes the method name in a generated client, so it has to
     * exist, be unique, and read like a function. camelCase verb-first
     * (`listScreeningRules`) is the ecosystem convention and what
     * openapi-typescript / OpenAPI Generator expect; a dotted or spaced id gets
     * mangled into something unpredictable instead.
     */
    it('gives every operation a unique camelCase operationId', () => {
        const ops = operations();
        const ids = ops.map((o) => o.op.operationId);

        expect(ops.filter((o) => !o.op.operationId).map(label)).toEqual([]);

        const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i);
        expect(duplicates).toEqual([]);

        const malformed = ids.filter((id) => id && !/^[a-z][A-Za-z0-9]*$/.test(id));
        expect(malformed).toEqual([]);
    });

    /**
     * Security is declared document-wide (default-secure), so an operation
     * should only carry its own `security` when opting OUT. Pin that too: an
     * accidental `security: []` on an authenticated route would silently
     * document it as public.
     *
     * Note this list is SHORTER than the no-401 list above — the `optionalAuth`
     * routes keep the document default (they do accept and use a bearer) and
     * simply never 401. Only routes reachable with no credentials at all opt out.
     */
    it('opts out of auth only on the fully public routes', () => {
        const optedOut = operations()
            .filter((o) => Array.isArray(o.op.security) && o.op.security.length === 0)
            .map(label)
            .sort();
        expect(optedOut).toEqual([
            // Opts out of the BEARER requirement, not out of authorization — the
            // token in the path is the credential. `bearerAuth` is the only scheme
            // the document declares, so there is nothing truer to say here.
            'GET /api/v1/media/{token}',
            // no auth middleware at all — the anonymous public org page
            'GET /api/v1/organizations/slug/{slug}/profile',
            // the sender's name only; the link's token is what is presented
            'GET /api/v1/private-prompts/link/{token}',
            'GET /api/v1/resolve/{handle}',
            'GET /api/v1/users/handles',
            'GET /api/v1/users/{handle}',
            'POST /api/v1/audio/upload-pending',
            // Sign-in, session refresh/revoke, and key exchange: the caller has
            // no bearer session (or presents the refresh token / phone code /
            // AT Protocol handoff code / API key in the body as its credential).
            'POST /api/v1/auth/atproto/responder',
            'POST /api/v1/auth/otp/verify',
            'POST /api/v1/auth/session/refresh',
            'POST /api/v1/auth/session/revoke',
            'POST /api/v1/auth/token',
            'POST /api/v1/ingest/{id}',
            'POST /api/v1/reach',
            'POST /api/v1/reports',
        ]);
    });

    it('excludes the system callback surface', () => {
        const leaked = operations()
            .filter((o) => o.path.includes('/system/') || o.path.startsWith('/api/v1/call-forwarding'))
            .map(label);
        expect(leaked).toEqual([]);
    });

    /**
     * Literal-vs-parameter path collisions, pinned.
     *
     * A pair like `/users/me` ⟷ `/users/{handle}` is ambiguous by the OpenAPI
     * spec's reckoning: one URL matches both templates. Hono resolves them by
     * REGISTRATION ORDER, so each pair below is correct only for as long as the
     * literal route stays mounted before the parameterized one. `app.ts` says so
     * in prose ("MOUNTED LAST of the `/users/*` routers"), which is not a thing
     * that fails when violated.
     *
     * None of these is a reachable bug today — see the resolution assertions in
     * `app.test.ts`, which prove the literal routes still win. This list exists
     * to stop the set from GROWING silently, which it already did once: step 3
     * added `/users/{handle}` and with it three new pairs, and nothing noticed.
     *
     * Adding a route that collides with an existing one fails here. That is the
     * prompt to ask whether the new path should be disambiguated (e.g.
     * `/organizations/by-slug/{slug}`) rather than to extend this list by reflex.
     */
    it('introduces no new ambiguous paths', () => {
        const segments = (p: string) => p.split('/').filter(Boolean);
        const paths = [...new Set(operations().map((o) => o.path))].sort();
        const pairs: string[] = [];

        for (let i = 0; i < paths.length; i++) {
            for (let j = i + 1; j < paths.length; j++) {
                const a = segments(paths[i]);
                const b = segments(paths[j]);
                if (a.length !== b.length) continue;
                let ambiguous = true;
                let differing = 0;
                for (let k = 0; k < a.length; k++) {
                    if (a[k] === b[k]) continue;
                    const aParam = a[k].startsWith('{');
                    const bParam = b[k].startsWith('{');
                    // One literal, one parameter → the same URL can match both.
                    if (aParam !== bParam) { differing++; continue; }
                    // Two different literals (or two params) → disjoint.
                    ambiguous = false;
                    break;
                }
                if (ambiguous && differing > 0) pairs.push(`${paths[i]} ⟷ ${paths[j]}`);
            }
        }

        expect(pairs.sort()).toEqual([
            '/api/v1/organizations/slug/{slug} ⟷ /api/v1/organizations/{orgId}/group',
            '/api/v1/organizations/slug/{slug} ⟷ /api/v1/organizations/{orgId}/invites',
            '/api/v1/organizations/slug/{slug} ⟷ /api/v1/organizations/{orgId}/members',
            '/api/v1/organizations/slug/{slug} ⟷ /api/v1/organizations/{orgId}/people',
            '/api/v1/organizations/slug/{slug} ⟷ /api/v1/organizations/{orgId}/prompts',
            '/api/v1/organizations/slug/{slug} ⟷ /api/v1/organizations/{orgId}/settings',
            '/api/v1/organizations/slug/{slug} ⟷ /api/v1/organizations/{orgId}/transfer-ownership',
            '/api/v1/organizations/slug/{slug}/profile ⟷ /api/v1/organizations/{orgId}/invites/{inviteId}',
            '/api/v1/organizations/slug/{slug}/profile ⟷ /api/v1/organizations/{orgId}/members/{userId}',
            // DELETE only, against `profile`'s GET, so neither can shadow the other.
            '/api/v1/organizations/slug/{slug}/profile ⟷ /api/v1/organizations/{orgId}/prompts/{postId}',
            // Same family as the two below; `prompts.ts` registers `/by-author/*`
            // first, and `prompts-audio.test.ts` asserts `/by-author/audio`
            // still reaches it.
            '/api/v1/prompts/by-author/{authorId} ⟷ /api/v1/prompts/{postId}/audio',
            '/api/v1/prompts/by-author/{authorId} ⟷ /api/v1/prompts/{postId}/bluesky-post',
            '/api/v1/prompts/by-author/{authorId} ⟷ /api/v1/prompts/{postId}/replies',
            '/api/v1/prompts/by-author/{authorId} ⟷ /api/v1/prompts/{postId}/status',
            // POST, against `by-author`'s GET: Hono routes by method as well, so
            // the two cannot shadow each other. Listed because this check goes
            // by path alone.
            '/api/v1/prompts/by-author/{authorId} ⟷ /api/v1/prompts/{postId}/transcribe',
            '/api/v1/prompts/by-author/{authorId} ⟷ /api/v1/prompts/{postId}/visibility',
            '/api/v1/replies/feed ⟷ /api/v1/replies/{replyId}',
            // The listener's account page. `replies.ts` registers `/mine`
            // before `/{replyId}`, and `replies-deletion.test.ts` asserts a GET
            // of `/replies/mine` reaches the list, not the single-reply read.
            '/api/v1/replies/mine ⟷ /api/v1/replies/{replyId}',
            '/api/v1/replies/search ⟷ /api/v1/replies/{replyId}',
            '/api/v1/users/handles ⟷ /api/v1/users/{handle}',
            '/api/v1/users/me ⟷ /api/v1/users/{handle}',
            '/api/v1/users/switch-org ⟷ /api/v1/users/{handle}',
        ]);
    });
});

describe('public OpenAPI document', () => {
    const full = fullDocument();
    const pub = buildPublicOpenApi(full) as Record<string, unknown> & {
        paths: Record<string, Record<string, Operation>>;
        servers: { url: string }[];
        tags: { name: string }[];
        components?: Record<string, Record<string, unknown>>;
    };

    /**
     * Membership is DERIVED — accepts `api`, or anonymous and flagged — so this
     * pin is a review signal, not the source of truth. A new id here means a
     * route started accepting API tokens, which publishes it.
     */
    it('contains exactly the api-audience and flagged anonymous operations', () => {
        const ids = operations(pub).map((o) => o.op.operationId).sort();
        const derived = operations(full)
            .filter((o) => isPublicOperation(o.op as Record<string, unknown>))
            .map((o) => o.op.operationId)
            .sort();
        expect(ids).toEqual(derived);
        expect(ids).toEqual([
            'createReply',
            'exchangeApiKey',
            'exportReplies',
            'getPrompt',
            'getPublicProfile',
            'ingestInboundWebhookAudio',
            'streamReplyDownload',
            'uploadAudio',
            'uploadPendingAudio',
        ]);
    });

    /**
     * A flagged `optionalAuth()` route is published as its anonymous call only.
     * Its bearer is honoured for its own audiences (the first-party creator
     * session), and any other token, an API token included, is treated as
     * anonymous, so documenting the bearer would promise a partner something
     * the route does not do. The runtime is untouched: the full document still
     * says optional, and the credential-free pins above are unchanged.
     */
    it('publishes a flagged optional-auth route as its anonymous call only', () => {
        expect(full.paths['/api/v1/prompts/{postId}']!.get!.security).toEqual([{}, { bearerAuth: [] }]);
        expect(full.paths['/api/v1/prompts/{postId}']!.get!['x-voxpop-audiences']).toEqual(['creator']);
        expect(pub.paths['/api/v1/prompts/{postId}']!.get!.security).toEqual([]);
        // An operation in by audience keeps its bearer.
        expect(pub.paths['/api/v1/exports/replies']!.get!.security).toEqual([{ bearerAuth: [] }]);
    });

    it('publishes components under domain names, never supply-chain ones', () => {
        const names = Object.keys(pub.components?.schemas ?? {});
        expect(names.filter((n) => /^(Antiphony|Composed)|Record$/.test(n))).toEqual([]);
        expect(names).toContain('PromptView');
    });

    /**
     * The anonymous reads promise an outside caller only what they get
     * (`lib/public-views.ts`). 0.1.x published the internal shapes, which named
     * the author's email and phone and the creator's reach counts: never sent
     * to a stranger, but promised to them in writing.
     */
    describe('anonymous reads', () => {
        const ANONYMOUS_READS = [
            { path: '/api/v1/prompts/{postId}', schema: PromptViewPublic },
            { path: '/api/v1/users/{handle}', schema: ProfileViewPublic },
        ];
        const NEVER_PROMISED = ['email', 'phoneNumber', 'settings', 'tier', 'views', 'listens', 'engagement', 'viewer'];

        /** Every property name under `value`, following `$ref`s into the public document. */
        const propertyNames = (value: unknown, seen = new Set<string>()): string[] => {
            if (Array.isArray(value)) return value.flatMap((v) => propertyNames(v, seen));
            if (!value || typeof value !== 'object') return [];
            const out: string[] = [];
            for (const [k, v] of Object.entries(value)) {
                if (k === '$ref' && typeof v === 'string' && !seen.has(v)) {
                    seen.add(v);
                    const [, , type, name] = v.split('/');
                    out.push(...propertyNames(pub.components?.[type]?.[name], seen));
                } else if (k === 'properties' && v && typeof v === 'object') {
                    out.push(...Object.keys(v), ...propertyNames(v, seen));
                } else {
                    out.push(...propertyNames(v, seen));
                }
            }
            return out;
        };

        it.each(ANONYMOUS_READS)('$path names no private or author-only field', ({ path }) => {
            const ok = pub.paths[path]!.get!.responses!['200']!;
            expect(propertyNames(ok).filter((n) => NEVER_PROMISED.includes(n))).toEqual([]);
        });

        it.each(ANONYMOUS_READS)('$path shows an example that its published schema accepts', ({ path, schema }) => {
            const example = pub.paths[path]!.get!.responses!['200']!.content!['application/json']!.example as {
                data: unknown;
            };
            expect(() => schema.strict().parse(example.data)).not.toThrow();
        });

        it('swaps the response only on public operations', () => {
            const swapped = operations(full).filter((o) => 'x-voxpop-public-response' in o.op);
            expect(swapped.every((o) => isPublicOperation(o.op as Record<string, unknown>))).toBe(true);
            expect(swapped.map((o) => o.op.operationId).sort()).toEqual(['getPrompt', 'getPublicProfile']);
        });

        it('leaves the internal document describing the first-party shape', () => {
            const internal = full.paths['/api/v1/prompts/{postId}']!.get!.responses!['200']!.content![
                'application/json'
            ]!.schema as { properties: { data: { $ref: string } } };
            expect(internal.properties.data.$ref).toBe('#/components/schemas/AntiphonyPromptSummary');
        });
    });

    it('carries no internal bookkeeping keys', () => {
        expect(JSON.stringify(pub)).not.toContain('x-voxpop-');
    });

    it('replaces info and keeps only the production server', () => {
        expect(pub.info).toEqual(PUBLIC_OPENAPI_INFO);
        expect(pub.servers.map((s) => s.url)).toEqual(['https://api.voxpop.audio']);
    });

    it('keeps exactly the tags its operations use', () => {
        const used = new Set(operations(pub).flatMap((o) => o.op.tags ?? []));
        expect(pub.tags.map((t) => t.name).sort()).toEqual([...used].sort());
    });

    /** Pruning must not cut a referenced component, nor keep an orphan. */
    it('resolves every $ref and keeps no unreferenced schema', () => {
        const refs = new Set<string>();
        const walk = (v: unknown): void => {
            if (Array.isArray(v)) v.forEach(walk);
            else if (v && typeof v === 'object') {
                for (const [k, x] of Object.entries(v)) {
                    if (k === '$ref' && typeof x === 'string') refs.add(x);
                    else walk(x);
                }
            }
        };
        walk(pub);
        const dangling = [...refs].filter((r) => {
            const [, , type, name] = r.split('/');
            return pub.components?.[type]?.[name] === undefined;
        });
        expect(dangling).toEqual([]);

        const orphans = Object.keys(pub.components?.schemas ?? {}).filter(
            (name) => !refs.has(`#/components/schemas/${name}`),
        );
        expect(orphans).toEqual([]);
    });

    /**
     * Phase 1 of `specs/drafts/public-api-spec.md`: a public operation is fit to
     * publish only when it says which error codes it returns, shows an
     * example, and is described for a reader outside this repo.
     */
    describe('publication gate', () => {
        const publicOps = operations(full).filter((o) => isPublicOperation(o.op as Record<string, unknown>));
        const publishedOp = (o: { path: string; method: string }) => pub.paths[o.path]![o.method]!;
        const errorStatuses = (op: Operation) =>
            Object.keys(op.responses ?? {})
                .map(Number)
                .filter((s) => s >= 400);

        it('declares registered error codes on every public operation', () => {
            const bad = publicOps
                .filter((o) => {
                    const codes = o.op['x-voxpop-error-codes'];
                    return !Array.isArray(codes) || codes.length === 0 || !codes.every(isErrorCode);
                })
                .map(label);
            expect(bad).toEqual([]);
        });

        it('covers every documented error status with a code, and no code without a status', () => {
            const problems = publicOps.flatMap((o) => {
                const codes = (o.op['x-voxpop-error-codes'] ?? []).filter(isErrorCode);
                const statuses = errorStatuses(o.op);
                const uncovered = statuses
                    .filter((s) => !codes.some((c) => (ERROR_CODES[c].statuses as readonly number[]).includes(s)))
                    .map((s) => `${label(o)}: ${s} has no code`);
                const orphaned = codes
                    .filter((c) => !ERROR_CODES[c].statuses.some((s) => statuses.includes(s)))
                    .map((c) => `${label(o)}: ${c} has no documented status`);
                return [...uncovered, ...orphaned];
            });
            expect(problems).toEqual([]);
        });

        it('types error.code as an enum on every public error response', () => {
            const untyped = operations(pub).flatMap((o) =>
                errorStatuses(o.op)
                    .filter((s) => {
                        const code = o.op.responses?.[s]?.content?.['application/json']?.schema?.properties?.error as
                            | { properties?: { code?: { enum?: unknown[] } } }
                            | undefined;
                        return !Array.isArray(code?.properties?.code?.enum);
                    })
                    .map((s) => `${label(o)} ${s}`),
            );
            expect(untyped).toEqual([]);
        });

        it('shows at least one response example on every public operation', () => {
            const missing = operations(pub)
                .filter(
                    (o) =>
                        !Object.values(o.op.responses ?? {}).some((r) =>
                            Object.values(r.content ?? {}).some((m) => m.example !== undefined),
                        ),
                )
                .map(label);
            expect(missing).toEqual([]);
        });

        it('gives every public operation a public description', () => {
            const missing = publicOps.filter((o) => !o.op['x-voxpop-public-description']?.trim()).map(label);
            expect(missing).toEqual([]);
            for (const o of publicOps) {
                expect(publishedOp(o).description).toBe(o.op['x-voxpop-public-description']);
            }
        });

        /**
         * Examples are skipped: they show the wire as it is, and the wire
         * carries protocol identifiers (`dev.antiphony.*` in a post `uri` and an
         * embed `$type`). Those are a known shape finding, not prose, and an
         * example that hid them would be wrong. Descriptions, summaries and
         * every other key are still scanned.
         */
        it('uses no internal vocabulary in any public operation', () => {
            const withoutExamples = (v: unknown): unknown => {
                if (Array.isArray(v)) return v.map(withoutExamples);
                if (v && typeof v === 'object') {
                    return Object.fromEntries(
                        Object.entries(v)
                            .filter(([k]) => k !== 'example' && k !== 'examples' && k !== '$type')
                            .map(([k, x]) => [k, withoutExamples(x)]),
                    );
                }
                return v;
            };
            const hits = operations(pub).flatMap((o) => {
                const text = JSON.stringify(withoutExamples(o.op));
                return INTERNAL_VOCABULARY.filter((re) => re.test(text)).map((re) => `${label(o)}: ${re}`);
            });
            expect(hits).toEqual([]);
        });
    });
});
