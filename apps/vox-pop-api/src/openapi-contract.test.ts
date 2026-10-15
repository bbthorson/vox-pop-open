import { describe, it, expect } from 'vitest';
import { app, OPENAPI_INFO } from './app.js';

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
    responses?: Record<string, { description?: string }>;
    security?: unknown[];
    tags?: string[];
    summary?: string;
    description?: string;
}

function operations(): { path: string; method: string; op: Operation }[] {
    const instance = app() as unknown as {
        getOpenAPI31Document: (c: typeof OPENAPI_INFO) => {
            paths: Record<string, Record<string, Operation>>;
        };
    };
    const doc = instance.getOpenAPI31Document(OPENAPI_INFO);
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
     * The inverse of the 401 check: rather than asserting every route declares
     * one, pin the exact set that does NOT. Each is genuinely reachable without
     * credentials (`optionalAuth`, or no auth at all), so a NEW entry appearing
     * here means an authenticated route lost its 401 — or, worse, that a route
     * meant to be authenticated isn't.
     */
    it('omits 401 only on the known-anonymous routes', () => {
        const anonymous = operations()
            .filter((o) => !o.op.responses?.['401'])
            .map(label)
            .sort();
        expect(anonymous).toEqual([
            // no bearer, but NOT unauthenticated — the path token is the
            // credential, because an `<a href>` and an OS download manager can
            // carry one and cannot carry a bearer. Scoped to one reply, five-minute
            // TTL, and the route re-checks ownership. See rest/media.ts.
            'GET /api/v1/media/{token}',
            // optionalAuth — public org pages, owner-aware when a bearer is sent
            'GET /api/v1/organizations/slug/{slug}',
            'GET /api/v1/organizations/slug/{slug}/profile',
            // optionalAuth — a creator's public prompt list
            'GET /api/v1/prompts/by-author/{authorId}',
            // no auth at all — public identity surface (Stance A)
            'GET /api/v1/resolve/{handle}',
            'GET /api/v1/users/handles',
            'GET /api/v1/users/{handle}',
            // no auth at all — the off-site embed has no actor yet
            'POST /api/v1/audio/upload-pending',
            // no auth at all — phone OTP endpoints for public capture flow
            'POST /api/v1/auth/otp/send',
            'POST /api/v1/auth/otp/verify',
            // no auth at all — the reach beacon counts anonymous responders,
            // who are the majority of the people it exists to count
            'POST /api/v1/reach',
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
            'GET /api/v1/resolve/{handle}',
            'GET /api/v1/users/handles',
            'GET /api/v1/users/{handle}',
            'POST /api/v1/audio/upload-pending',
            // Sign-in and key exchange: the caller has no session yet. The
            // phone code, or the API key in the body, is the credential.
            'POST /api/v1/auth/otp/send',
            'POST /api/v1/auth/otp/verify',
            'POST /api/v1/auth/token',
            'POST /api/v1/reach',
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
            '/api/v1/organizations/slug/{slug} ⟷ /api/v1/organizations/{orgId}/invites',
            '/api/v1/organizations/slug/{slug} ⟷ /api/v1/organizations/{orgId}/members',
            '/api/v1/organizations/slug/{slug} ⟷ /api/v1/organizations/{orgId}/prompts',
            '/api/v1/organizations/slug/{slug}/profile ⟷ /api/v1/organizations/{orgId}/invites/{inviteId}',
            '/api/v1/organizations/slug/{slug}/profile ⟷ /api/v1/organizations/{orgId}/members/{userId}',
            // Same family as the two below; `prompts.ts` registers `/by-author/*`
            // first, and `prompts-audio.test.ts` asserts `/by-author/audio`
            // still reaches it.
            '/api/v1/prompts/by-author/{authorId} ⟷ /api/v1/prompts/{postId}/audio',
            '/api/v1/prompts/by-author/{authorId} ⟷ /api/v1/prompts/{postId}/replies',
            '/api/v1/prompts/by-author/{authorId} ⟷ /api/v1/prompts/{postId}/status',
            '/api/v1/replies/feed ⟷ /api/v1/replies/{replyId}',
            '/api/v1/replies/search ⟷ /api/v1/replies/{replyId}',
            '/api/v1/users/handles ⟷ /api/v1/users/{handle}',
            '/api/v1/users/me ⟷ /api/v1/users/{handle}',
            '/api/v1/users/switch-org ⟷ /api/v1/users/{handle}',
        ]);
    });
});
