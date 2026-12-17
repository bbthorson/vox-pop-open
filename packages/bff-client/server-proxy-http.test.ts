import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('react', () => ({
    // Per-argument memoization matches the real React `cache()` contract.
    // Unique handles across tests naturally miss the cache; a thrown call
    // doesn't populate the map, so retries re-execute. Multi-test suites
    // that share args should `vi.resetModules()` between tests.
    cache: <T extends (...args: unknown[]) => unknown>(fn: T): T => {
        const map = new Map<string, unknown>();
        return ((...args: unknown[]) => {
            const key = JSON.stringify(args);
            if (!map.has(key)) map.set(key, fn(...args));
            return map.get(key);
        }) as T;
    },
}));

// No `next/headers` mock: this module no longer reads it. The caller's token
// arrives through `setBearerTokenResolver`, and WHERE that token comes from
// (Authorization header first, session cookie second) is apps/web's concern —
// tested in apps/web/src/instrumentation.test.ts alongside the code that does it.

// A default BFF base for the suite. Individual tests reset it to the value they
// assert on; the impl now REQUIRES it (post-E2 there is no core-api fallback),
// so a suite-level default keeps helper-only setups from throwing.
process.env.VOXPOP_API_BASE_URL = 'https://bff.example.com';

vi.mock('./constants', () => ({
    SESSION_COOKIE_NAME: '__session',
}));

import { httpImpl, setBearerTokenResolver, setClientIpResolver } from './server-proxy-http';

/**
 * The viewer has a session. The transport re-wraps whatever raw token the
 * resolver yields as `Authorization: Bearer ...`.
 *
 * The string passed is the RAW token — the cookie value, or the header's value
 * with its `Bearer ` prefix already stripped. Which of those it came from is
 * apps/web's business, not this module's.
 */
const sessionPresent = (token: string) => {
    setBearerTokenResolver(() => token);
};

/**
 * Anonymous render — no session, no Authorization header. Also the permanent
 * state for apps/public, which registers no resolver at all.
 */
const sessionAbsent = () => {
    setBearerTokenResolver(() => null);
};

/**
 * The shared `getJson` transport contract. Every read goes through it, so these
 * guarantees are tested once here rather than per-method: the base is the
 * configured BFF (never a request header — that's an SSRF vector), the session
 * is forwarded as a Bearer token, and a bad response fails loudly.
 */
describe('serverProxy transport (getJson)', () => {
    beforeEach(() => {
        sessionAbsent();
        setClientIpResolver(() => null);
        vi.stubEnv('VOXPOP_API_BASE_URL', 'https://bff.example.com');
        vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', undefined);
        vi.stubEnv('SYSTEM_AUTH_TOKEN_PUBLIC', undefined);
    });

    const okJson = (data: unknown) =>
        vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: true, data }) });

    it('hits the configured BFF base, forwards the session as Bearer, and sets no-store', async () => {
        sessionPresent('session-token');
        const fetchMock = okJson({ type: 'user', profile: { id: 'u1' } });
        vi.stubGlobal('fetch', fetchMock);

        await httpImpl.feeds!.getCachedHandleResolution!('alice');

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://bff.example.com/api/v1/resolve/alice');
        expect(init.headers).toEqual({ authorization: 'Bearer session-token' });
        expect(init.cache).toBe('no-store');
    });

    it('forwards x-voxpop-client-ip with x-system-auth when clientIpResolver and a caller secret are configured', async () => {
        setClientIpResolver(() => '198.51.100.42');
        vi.stubEnv('SYSTEM_AUTH_TOKEN_PUBLIC', 'p'.repeat(40));
        const fetchMock = okJson({ type: 'user', profile: { id: 'u2' } });
        vi.stubGlobal('fetch', fetchMock);

        await httpImpl.feeds!.getCachedHandleResolution!('bob');

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({
            'x-voxpop-client-ip': '198.51.100.42',
            'x-system-auth': 'p'.repeat(40),
        });
    });

    it('omits client IP forwarding headers when no system-auth secret is configured', async () => {
        setClientIpResolver(() => '198.51.100.42');
        const fetchMock = okJson({ type: 'user', profile: { id: 'u3' } });
        vi.stubGlobal('fetch', fetchMock);

        await httpImpl.feeds!.getCachedHandleResolution!('carol');

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({});
    });

    it('url-encodes path segments', async () => {
        sessionAbsent();
        const fetchMock = okJson(null);
        vi.stubGlobal('fetch', fetchMock);

        await httpImpl.feeds!.getCachedHandleResolution!('name with spaces');

        expect(fetchMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/resolve/name%20with%20spaces');
    });

    it('ignores spoofed Host / X-Forwarded-Host on the incoming request (SSRF guard)', async () => {
        // The guard is that the base comes from VOXPOP_API_BASE_URL alone. The
        // transport never reads request headers for it, so there is nothing to
        // spoof through — a session is set here only to exercise the authed path.
        sessionPresent('victim-session');
        const fetchMock = okJson(null);
        vi.stubGlobal('fetch', fetchMock);

        await httpImpl.feeds!.getCachedHandleResolution!('spoofy');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://bff.example.com/api/v1/resolve/spoofy');
        expect(url).not.toContain('evil.com');
    });

    it('omits Authorization entirely when there is no session', async () => {
        sessionAbsent();
        const fetchMock = okJson(null);
        vi.stubGlobal('fetch', fetchMock);

        await httpImpl.feeds!.getCachedHandleResolution!('anon');

        expect(fetchMock.mock.calls[0][1].headers).toEqual({});
    });

    it('honors a resolver registered through a DIFFERENT module instance', async () => {
        // Regression cover for the 2026-08-05 dashboard lockout.
        //
        // apps/web registers the resolver from `instrumentation.ts`; renders read
        // it back from page code. A Next production build compiles those into
        // separate webpack bundles, each with its own copy of this module — so
        // when the resolver lived in a module-level `let`, registration was
        // invisible to the reader. `resolveBearerToken()` then returned its
        // anonymous default and every authenticated BFF call went out with no
        // Authorization header, 401'ing the whole dashboard.
        //
        // A re-imported module is the unit-test stand-in for that second bundle.
        vi.resetModules();
        const otherInstance = await import('./server-proxy-http');
        expect(otherInstance.httpImpl).not.toBe(httpImpl);

        // Register on the OTHER instance (the "instrumentation" side)…
        otherInstance.setBearerTokenResolver(() => 'token-from-instrumentation');

        const fetchMock = okJson(null);
        vi.stubGlobal('fetch', fetchMock);

        // …and read through THIS one (the "render" side).
        await httpImpl.feeds!.getCachedHandleResolution!('cross-bundle');

        expect(fetchMock.mock.calls[0][1].headers).toEqual({
            authorization: 'Bearer token-from-instrumentation',
        });
    });

    it('throws on a non-ok response', async () => {
        sessionAbsent();
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({}) }));
        await expect(httpImpl.feeds!.getCachedHandleResolution!('non-ok-handle')).rejects.toThrow();
    });

    it('throws on a malformed envelope', async () => {
        sessionAbsent();
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ nope: 1 }) }));
        await expect(httpImpl.feeds!.getCachedHandleResolution!('malformed-handle')).rejects.toThrow(/malformed envelope/);
    });

    it('throws on a success:false body', async () => {
        sessionAbsent();
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: false, error: 'nope' }) }));
        await expect(httpImpl.feeds!.getCachedHandleResolution!('unsuccess-handle')).rejects.toThrow(/non-success/);
    });

    it('throws when the inner data fails its schema', async () => {
        sessionAbsent();
        // HandleResolutionSchema needs a discriminant; a bare object fails it.
        vi.stubGlobal('fetch', okJson({ garbage: true }));
        await expect(httpImpl.feeds!.getCachedHandleResolution!('badschema-handle')).rejects.toThrow(/invalid data/);
    });
});


/**
 * The RSC read path — served entirely by the Vox Pop BFF (Stream 4 E2).
 *
 * Before E2 every method had a second arm ("core-api if VOXPOP_API_BASE_URL is
 * unset"); that fallback pointed at a service that no longer exists, so it was
 * deleted and the base is now REQUIRED. These tests assert the sole BFF path,
 * plus the two failure modes the deletion introduced: an unset base throws, and
 * a by-uid profile read for anyone but the viewer throws (there is no
 * addressable fallback to silently answer it).
 */
describe('serverProxy httpImpl — BFF reads', () => {
    beforeEach(() => {
        sessionAbsent();
    });

    // Flat authorId/authorDid — the real deployed Antiphony shape (headless; no
    // nested author). Mirrors what api.antiphony.dev returns.
    const promptSummaryWire = (id: string) => ({
        uri: `at://did:web:voxpop.audio/dev.antiphony.audio.post/${id}`,
        cid: 'bafyprompt',
        kind: 'prompt',
        authorId: 'author-uid',
        authorDid: 'did:plc:author',
        record: { text: 'Body of the prompt', title: 'Headline', createdAt: '2026-07-05T00:00:00.000Z' },
        embed: {
            $type: 'dev.antiphony.embed.audio#view',
            url: 'https://cdn.example.com/p.webm',
            transcript: { segments: [], text: 'prompt transcript' },
        },
        viewer: { isAuthor: true, canReply: true },
        replyCount: 2,
        lastReplyAt: '2026-07-05T01:00:00.000Z',
    });

    const replyPostWire = (id: string, rootId: string) => ({
        uri: `at://did:web:voxpop.audio/dev.antiphony.audio.post/${id}`,
        cid: 'bafyreply',
        kind: 'reply',
        authorId: 'responder-uid',
        // Composed reply view (F4): the BFF hydrates the replier `author`.
        author: { id: 'responder-uid', handle: 'responder.bsky.social', displayName: 'Responder' },
        isRead: false,
        record: {
            text: '',
            createdAt: '2026-07-05T00:30:00.000Z',
            reply: {
                root: { uri: `at://did:web:voxpop.audio/dev.antiphony.audio.post/${rootId}`, cid: 'bafyprompt' },
                parent: { uri: `at://did:web:voxpop.audio/dev.antiphony.audio.post/${rootId}`, cid: 'bafyprompt' },
            },
        },
        embed: {
            $type: 'dev.antiphony.embed.audio#view',
            url: 'https://cdn.example.com/r.webm',
            waveform: [0, 50, 100],
        },
        viewer: { isAuthor: false, canReply: true },
    });

    it('routes getPromptsForUser to the BFF list endpoint and maps to PromptView[]', async () => {
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { items: [promptSummaryWire('prompt1')], nextCursor: null } }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await httpImpl.prompts!.getPromptsForUser!('ignored-uid', 20);

        const [url] = fetchMock.mock.calls[0];
        // Hits the BFF's own list route (viewer derived from auth), NOT the
        // legacy core-api `/users/{id}/prompts`.
        expect(url).toBe('https://bff.example.com/api/v1/prompts?limit=20');
        expect(result).toHaveLength(1);
        expect(result[0].record.id).toBe('prompt1');
        expect(result[0].record.title).toBe('Headline');
        expect(result[0].transcription).toBe('prompt transcript');
        expect(result[0].replyCount).toBe(2);
    });

    it('routes getRepliesForPrompt to the BFF thread endpoint and maps to ReplyView[]', async () => {
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { items: [replyPostWire('reply1', 'prompt1')], nextCursor: null } }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await httpImpl.replies!.getRepliesForPrompt!('prompt1', 'viewer-uid');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://bff.example.com/api/v1/prompts/prompt1/replies?limit=100');
        expect(result).toHaveLength(1);
        expect(result[0].record.id).toBe('reply1');
        expect(result[0].record.promptId).toBe('prompt1');
        expect(result[0].record.authorId).toBe('responder-uid');
        expect(result[0].author.id).toBe('responder-uid');
        expect(result[0].recipient.id).toBe('viewer-uid');
    });

    it('pages through the whole thread — follows nextCursor until null', async () => {
        sessionPresent('bff-session');
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ success: true, data: { items: [replyPostWire('reply1', 'prompt1')], nextCursor: 'reply1' } }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ success: true, data: { items: [replyPostWire('reply2', 'prompt1')], nextCursor: null } }),
            });
        vi.stubGlobal('fetch', fetchMock);

        const result = await httpImpl.replies!.getRepliesForPrompt!('prompt1', 'viewer-uid');

        // Two upstream pages fetched; the second carries the prior page's cursor.
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/prompts/prompt1/replies?limit=100');
        expect(fetchMock.mock.calls[1][0]).toBe('https://bff.example.com/api/v1/prompts/prompt1/replies?limit=100&cursor=reply1');
        expect(result.map((r) => r.record.id)).toEqual(['reply1', 'reply2']);
    });

    it('routes getFeed to the BFF inbox feed and maps to ReplyView[]', async () => {
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                success: true,
                data: { items: [replyPostWire('reply1', 'prompt1'), replyPostWire('reply2', 'prompt7')], nextCursor: 'reply2' },
            }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await httpImpl.replies!.getFeed!(
            { status: 'live', readStatus: 'all', promptId: 'prompt1' },
            { limit: 20 },
        );

        const [url] = fetchMock.mock.calls[0];
        // App-layer filters ARE forwarded now — the BFF applies them in-process
        // (post-#732 fix), and the SSR seed must send the same filters the client
        // hook will, or a deep-linked filter would seed the wrong cache key.
        expect(url).toBe(
            'https://bff.example.com/api/v1/replies/feed?limit=20&promptId=prompt1&status=live&readStatus=all',
        );
        expect(result.items).toHaveLength(2);
        expect(result.items[0].record.id).toBe('reply1');
        expect(result.items[0].record.promptId).toBe('prompt1');
        expect(result.items[1].record.promptId).toBe('prompt7');
        expect(result.nextCursor).toBe('reply2');
    });

    it('routes getById to the BFF single-reply endpoint and maps to ReplyView (F7 G3)', async () => {
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            // The BFF returns a SINGLE composed reply as `data` (not `{ items }`).
            json: async () => ({ success: true, data: replyPostWire('reply1', 'prompt1') }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await httpImpl.replies!.getById!('reply1');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://bff.example.com/api/v1/replies/reply1');
        expect(result).not.toBeNull();
        expect(result!.record.id).toBe('reply1');
        expect(result!.record.promptId).toBe('prompt1');
        expect(result!.author.id).toBe('responder-uid');
    });

    it('getById returns null when the BFF 404s the reply (deep-link gone state)', async () => {
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'Reply not found' } }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await httpImpl.replies!.getById!('gone');

        expect(fetchMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/replies/gone');
        expect(result).toBeNull();
    });

    it('throws when VOXPOP_API_BASE_URL is unset — there is no core-api fallback to degrade to', async () => {
        vi.stubEnv('VOXPOP_API_BASE_URL', undefined);
        sessionPresent('any-session');
        // A missing base must fail LOUDLY at the first read, not silently point
        // at a service that was deleted in E2.
        await expect(httpImpl.prompts!.getPromptsForUser!('user-uid', 20)).rejects.toThrow(
            /VOXPOP_API_BASE_URL is not set/,
        );
    });

    it('routes getCachedHandleResolution to the BFF /resolve endpoint (F7 G3)', async () => {
        sessionAbsent();
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { type: 'user', profile: { id: 'u1', handle: 'brad' } } }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await httpImpl.feeds!.getCachedHandleResolution!('brad');

        expect(fetchMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/resolve/brad');
        expect(result).toEqual({ type: 'user', profile: { id: 'u1', handle: 'brad' } });
    });

    it('routes getCachedUserData to the BFF /users/:handle endpoint; 404 ⇒ null (F7 G3)', async () => {
        sessionAbsent();
        const okMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                success: true,
                data: { id: 'u1', handle: 'brad', displayName: 'Brad', email: 'brad@example.com' },
            }),
        });
        vi.stubGlobal('fetch', okMock);
        const found = await httpImpl.users!.getCachedUserData!('brad');
        expect(okMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/users/brad');
        expect(found!.id).toBe('u1');
        // Public projection strips viewer-only PII fields even if unexpectedly returned.
        expect('email' in found!).toBe(false);

        const missMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'User not found' } }),
        });
        vi.stubGlobal('fetch', missMock);
        const gone = await httpImpl.users!.getCachedUserData!('nobody');
        expect(gone).toBeNull();
    });

    it('routes getAllPublicHandles to the BFF /users/handles endpoint (F7 G3)', async () => {
        sessionAbsent();
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: ['brad', 'alice'] }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await httpImpl.users!.getAllPublicHandles!();

        expect(fetchMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/users/handles');
        expect(result).toEqual(['brad', 'alice']);
    });

    it('routes getCachedOrgProfileData to the BFF org route; 404 ⇒ null (F7 G3)', async () => {
        sessionAbsent();
        const missMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'Org not found' } }),
        });
        vi.stubGlobal('fetch', missMock);

        // Unique slug: getCachedOrgProfileData is `cache()`-wrapped and the
        // describe block above already memoized the common slugs.
        const result = await httpImpl.feeds!.getCachedOrgProfileData!('acme-g3-bff');

        expect(missMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/organizations/slug/acme-g3-bff/profile');
        expect(result).toBeNull();
    });

    // The BFF serves this natively now. A REAL org must come back as data — the
    // previous proxy could only 404, which `allowNull` turned into null and the
    // public page turned into notFound(), so every org profile was a silent hard
    // 404. A 404-only test would have passed throughout that outage; this is the
    // case that would have caught it.
    it('returns the org payload when the BFF resolves the slug', async () => {
        sessionAbsent();
        const hitMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                success: true,
                data: {
                    org: {
                        record: {
                            id: 'org-1',
                            slug: 'acme-live',
                            ownerId: 'u-owner',
                            name: 'Acme',
                            createdAt: new Date().toISOString(),
                        },
                    },
                    prompts: [],
                },
            }),
        });
        vi.stubGlobal('fetch', hitMock);

        const result = await httpImpl.feeds!.getCachedOrgProfileData!('acme-live');

        expect(result).not.toBeNull();
        expect(result!.org.record.id).toBe('org-1');
        expect(result!.prompts).toEqual([]);
    });

    it('getPromptsForUser walks every page instead of stopping at the first', async () => {
        // Stopping at page one hid every prompt past the newest 20 from the
        // Prompts tab, whose sort/search/filter assume the whole list.
        sessionPresent('bff-session');
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ success: true, data: { items: [promptSummaryWire('p1')], nextCursor: 'c2' } }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ success: true, data: { items: [promptSummaryWire('p2')], nextCursor: null } }),
            });
        vi.stubGlobal('fetch', fetchMock);

        const result = await httpImpl.prompts.getPromptsForUser('ignored-uid');

        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
            'https://bff.example.com/api/v1/prompts?limit=100',
            'https://bff.example.com/api/v1/prompts?limit=100&cursor=c2',
        ]);
        expect(result.map((p) => p.record.id)).toEqual(['p1', 'p2']);
    });

    it('routes getPromptsForOrgContext to the BFF org-prompts route (F7 G3)', async () => {
        sessionPresent('member-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { items: [], nextCursor: null } }),
        });
        vi.stubGlobal('fetch', fetchMock);

        await httpImpl.prompts!.getPromptsForOrgContext!('org-1', 20);

        expect(fetchMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/organizations/org-1/prompts?limit=20');
    });

    // The org branch now parses the SAME Antiphony-composed wire shape as
    // `getPromptsForUser` and adapts it through `adaptPrompt`. It used to parse
    // core-api's legacy `PromptViewSchema` directly — so a correct BFF response
    // would have failed the schema here even once the route was fixed. Pinned
    // against the shared `promptSummaryWire` fixture so the two dashboard
    // branches cannot drift apart on shape again.
    it('maps org-context prompts through the Antiphony adapter, like getPromptsForUser', async () => {
        sessionPresent('member-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                success: true,
                data: { items: [promptSummaryWire('org-prompt-1')], nextCursor: null },
            }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await httpImpl.prompts!.getPromptsForOrgContext!('org-1', 20);

        expect(result).toHaveLength(1);
        expect(result[0].record.id).toBe('org-prompt-1');
        expect(result[0].record.title).toBe('Headline');
        expect(result[0].transcription).toBe('prompt transcript');
        expect(result[0].replyCount).toBe(2);
    });

    // ---- F5: user profile + org list (the last two core-api reads on the
    // authenticated critical path). Each is pinned on BOTH sides of the gate —
    // the fallback matters as much as the new path, since unsetting the env is
    // the rollback plan.

    const profileWire = {
        id: 'user-uid',
        handle: 'brad',
        bio: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        stats: { followers: 0, following: 0, prompts: 0 },
    };

    /**
     * A token shaped like a Firebase session cookie / ID token: three dot-
     * separated segments with a base64url JSON payload carrying `sub`. Only the
     * payload is ever read (unverified, and only to pick a route), so the header
     * and signature can be anything.
     */
    const jwtWithSub = (sub: string) => {
        const payload = Buffer.from(JSON.stringify({ sub }))
            .toString('base64')
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/, '');
        return `h.${payload}.sig`;
    };

    it('routes getCachedUserByUid to the BFF /users/me when the uid IS the viewer', async () => {
        sessionPresent(jwtWithSub('user-uid'));
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: profileWire }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await httpImpl.users!.getCachedUserByUid!('user-uid');

        const [url] = fetchMock.mock.calls[0];
        // `/me`, NOT `/users/user-uid` — the BFF derives the viewer from the
        // token, so the uid argument is deliberately not in the path.
        expect(url).toBe('https://bff.example.com/api/v1/users/me');
        expect(result?.handle).toBe('brad');
    });

    it('reads the viewer uid from the Authorization HEADER, not just the cookie', async () => {
        // The SSR pipeline sets an upstream Authorization header and there is no
        // cookie. A viewer check that only consulted `cookies()` would find no
        // uid here, decide "not the viewer", and silently route every profile
        // read back to core-api — disabling the F5 gate without failing.
        sessionPresent(jwtWithSub('header-uid'));
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: profileWire }),
        });
        vi.stubGlobal('fetch', fetchMock);

        await httpImpl.users!.getUserDataByUid!('header-uid');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://bff.example.com/api/v1/users/me');
    });

    it('THROWS when a DIFFERENT uid is requested — there is no addressable fallback to answer it', async () => {
        // Viewer is `user-uid`, but the caller asks for someone else. Pre-E2 this
        // fell back to core-api's addressable `/users/{uid}`. That route is gone,
        // and silently returning the VIEWER'S profile for a different uid is the
        // worst failure available — so it throws. (Read others by handle.)
        sessionPresent(jwtWithSub('user-uid'));
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        await expect(httpImpl.users!.getUserDataByUid!('someone-else')).rejects.toThrow(
            /viewer-scoped/,
        );
        // And it never reached the network — the guard is before the fetch.
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('THROWS when the token carries no readable uid claim (can\'t prove it is the viewer)', async () => {
        // An opaque, non-JWT cookie — we cannot prove the uid is the viewer's, so
        // we must not answer as if it were.
        sessionPresent('opaque-not-a-jwt');
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        await expect(httpImpl.users!.getUserDataByUid!('user-uid')).rejects.toThrow(/viewer-scoped/);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('routes getUserOrganizations to the BFF /organizations when the gate is on', async () => {
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: [] }),
        });
        vi.stubGlobal('fetch', fetchMock);

        await httpImpl.organizations!.getUserOrganizations!('ignored-uid');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://bff.example.com/api/v1/organizations');
    });


    // ---- F5 pt.2: People. The BFF serves the same `EnrichedReplier[]` contract
    // from a write-time rollup instead of recomputing it from every prompt and
    // every reply. Both sides of the gate are pinned, as above.

    it('routes getPeopleList to the BFF projection-backed /people when the gate is on', async () => {
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: [] }),
        });
        vi.stubGlobal('fetch', fetchMock);

        await httpImpl.feeds!.getPeopleList!('ignored-uid', null);

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://bff.example.com/api/v1/people');
    });

    it('reads the org audience for an orgId, and the viewer\'s own without one', async () => {
        sessionPresent('bff-session');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: [] }),
        });
        vi.stubGlobal('fetch', fetchMock);

        await httpImpl.feeds!.getPeopleList!('ignored-uid', 'org-7');
        await httpImpl.feeds!.getPeopleList!('ignored-uid', null);

        expect(fetchMock.mock.calls[0][0]).toBe('https://bff.example.com/api/v1/organizations/org-7/people');
        expect(fetchMock.mock.calls[1][0]).toBe('https://bff.example.com/api/v1/people');
    });

    // ---- F5.5: the PUBLIC profile's prompt list moved to the BFF (Antiphony
    // post ids). F7 G3 then moved identity (handle→uid via /resolve) onto the
    // BFF too (Stance A), so the whole read is now single-origin on the BFF.

    it('routes getCachedUserProfileData: resolves the handle AND lists prompts on the BFF (F7 G3)', async () => {
        // Anonymous visitor — the public directory has no session.
        sessionAbsent();
        const fetchMock = vi.fn().mockImplementation(async (url: string) => {
            if (url.includes('/api/v1/resolve/')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        success: true,
                        data: { type: 'user', profile: { id: 'user-uid', handle: 'brad', displayName: 'Brad' } },
                    }),
                };
            }
            // The BFF by-author prompt list.
            return {
                ok: true,
                status: 200,
                json: async () => ({ success: true, data: { items: [promptSummaryWire('prompt1')], nextCursor: null } }),
            };
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await httpImpl.feeds!.getCachedUserProfileData!('brad');

        const urls = fetchMock.mock.calls.map((c) => c[0]);
        // Both halves are now on the BFF: identity resolution (Stance A)...
        expect(urls).toContain('https://bff.example.com/api/v1/resolve/brad');
        // ...and the prompt list, keyed by the resolved uid.
        expect(urls).toContain('https://bff.example.com/api/v1/prompts/by-author/user-uid');
        // Both fetches are on the BFF origin — there is no other base to leak to.
        expect(urls.every((u: string) => u.startsWith('https://bff.example.com'))).toBe(true);

        expect(result).not.toBeNull();
        expect(result!.profileUser.id).toBe('user-uid');
        expect(result!.allPromptsWithReplies).toHaveLength(1);
        // Antiphony post id — the whole point (was a legacy Firestore id before).
        expect(result!.allPromptsWithReplies[0].record.id).toBe('prompt1');
        // The prompt's author is stamped as the profile owner (not the raw wire
        // authorId), matching legacy hydration + giving the card a real handle.
        expect(result!.allPromptsWithReplies[0].author.id).toBe('user-uid');
        expect(result!.allPromptsWithReplies[0].author.handle).toBe('brad');
        expect(result!.allPromptsWithReplies[0].replies).toEqual([]);
        expect(result!.repliers).toEqual([]);
    });

    it('getCachedUserProfileData returns null for an unresolved handle, never hitting the BFF list', async () => {
        sessionAbsent();
        // Resolution 404s ⇒ getJson(allowNull) yields null ⇒ early return.
        const fetchMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: { message: 'not found' }, requestId: 'r' }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await httpImpl.feeds!.getCachedUserProfileData!('ghostprof');

        expect(result).toBeNull();
        // Only the resolve call happened — no by-author list for a non-user.
        expect(fetchMock.mock.calls.every((c) => !String(c[0]).includes('by-author'))).toBe(true);
    });

});
