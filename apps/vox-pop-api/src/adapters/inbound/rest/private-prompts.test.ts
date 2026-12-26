import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SPACE_NSID } from 'shared/nsid';
import type { PrivatePromptReceivedView, PrivatePromptSentView } from 'shared/types/private-prompts';
import { createPgHarness } from '../../outbound/postgres/testing/harness.js';
import { asResponder, asUser, jsonRequest } from '../../../testing/requests.js';

/**
 * Private prompts end to end: the real routes, access rule and SQL, over the
 * Antiphony stub (`lib/antiphony-stub.ts`), which keeps spaces, places replies
 * and deletes as Antiphony does.
 *
 * What it can't show is Antiphony's own half, that an anonymous `getPost` and an
 * unsigned audio URL both fail. That is checked against the live service.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());
vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);
// The per-client limits are `rate-limit.test.ts`'s; the daily quota is real here.
vi.mock('../../../middleware/rate-limit.js', async (orig) => ({
    ...(await orig<typeof import('../../../middleware/rate-limit.js')>()),
    rateLimit: () => async (_c: unknown, next: () => Promise<void>) => next(),
}));
vi.mock('../../../lib/atproto-handle-resolver.js', () => ({ resolveHandleToDid: vi.fn() }));
vi.mock('../../outbound/push/push-to-user.js', () => ({ pushToUser: vi.fn(async () => ({ devices: 1 })) }));
vi.mock('../../../lib/enrichment-queue.js', () => ({ enqueueReplyEnrichment: vi.fn(async () => undefined) }));
vi.mock('../../../lib/antiphony-client.js', async (orig) => {
    const actual = await orig<typeof import('../../../lib/antiphony-client.js')>();
    return {
        ...actual,
        putAntiphonySpace: vi.fn(actual.putAntiphonySpace),
        uploadBlobToAntiphony: vi.fn(actual.uploadBlobToAntiphony),
    };
});

const { app } = await import('../../../app.js');
const { resetAntiphonyStub } = await import('../../../lib/antiphony-stub.js');
const client = await import('../../../lib/antiphony-client.js');
const { resolveHandleToDid } = await import('../../../lib/atproto-handle-resolver.js');
const { pushToUser } = await import('../../outbound/push/push-to-user.js');
const { enqueueReplyEnrichment } = await import('../../../lib/enrichment-queue.js');
const { runTtlSweep } = await import('../../../lib/ttl-sweep.js');
const { deletePrivatePromptRow } = await import('../../../lib/ports/bindings.js');
const { eraseAccount } = await import('../../../lib/account-erasure.js');

const BASE = '/api/v1/private-prompts';
const SARA_DID = 'did:plc:sara';
const TEXT = 'Tell me about the day we met';

const server = app();
const api = (path: string, init?: RequestInit) => server.request(path, init);

async function addUser(uid: string, handle: string, name: string, did: string | null) {
    await harness.db.query(
        `INSERT INTO users (uid, handle, display_name, bluesky_did, bluesky_handle) VALUES ($1, $2, $3, $4, $5)`,
        [uid, handle, name, did, did ? `${handle}.test` : null],
    );
}

beforeEach(async () => {
    vi.stubEnv('VOXPOP_ANTIPHONY_STUB', 'true');
    await harness.reset();
    resetAntiphonyStub();
    await addUser('brad', 'brad', 'Brad', 'did:plc:brad');
    await addUser('sara', 'sara', 'Sara', SARA_DID);
    await addUser('mallory', 'mallory', 'Mallory', 'did:plc:mallory');
    await addUser('phone-only', 'phoneonly', 'Phone Only', null);
    vi.mocked(resolveHandleToDid).mockImplementation(async (handle) => (handle === 'sara.test' ? SARA_DID : null));
});
afterAll(() => harness.close());

function recording(fields: Record<string, string> = {}): FormData {
    const form = new FormData();
    form.set('file', new File([new Uint8Array([1, 2, 3])], 'note.webm', { type: 'audio/webm;codecs=opus' }));
    for (const [name, value] of Object.entries(fields)) form.set(name, value);
    return form;
}

const send = (fields: Record<string, string> = {}, headers: Record<string, string> = {}, as = 'brad') =>
    api(BASE, {
        method: 'POST',
        headers: { ...asUser(as), ...headers },
        body: recording({ recipient: '@Sara.test', text: TEXT, ...fields }),
    });

/** Send one and hand back its id and link token. */
async function sent(fields?: Record<string, string>, as?: string): Promise<{ id: string; token: string }> {
    const res = await send(fields, {}, as);
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: { id: string; link: string } };
    return { id: data.id, token: data.link.split('/').at(-1)! };
}

const reply = (token: string, headers = asUser('sara')) =>
    api(`${BASE}/link/${token}/reply`, { method: 'POST', headers, body: recording() });

async function replied(token: string): Promise<string> {
    const res = await reply(token);
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: { id: string } }).data.id;
}

async function readAsAuthor(id: string): Promise<PrivatePromptSentView> {
    const res = await api(`${BASE}/${id}`, { headers: asUser('brad') });
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: PrivatePromptSentView }).data;
}

const open = (token: string, headers = asUser('sara')) => api(`${BASE}/link/${token}/prompt`, { headers });

const rowCount = async (table: string) =>
    (await harness.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

/** A response with the parts that differ between any two requests taken out. */
async function comparable(res: Response, id: string): Promise<{ status: number; body: string }> {
    const body = (await res.text()).replaceAll(id, '<id>').replace(/"requestId":"[^"]*"/, '');
    return { status: res.status, body };
}

describe('sending and answering', () => {
    it('plays for the recipient, who replies, and the author hears it', async () => {
        const { id, token } = await sent();

        const first = await readAsAuthor(id);
        expect(first).toMatchObject({
            text: TEXT,
            recipient: { did: SARA_DID, handle: 'sara.test' },
            openedAt: null,
            playedAt: null,
            reply: null,
        });
        expect(first.expiresAt).not.toBeNull();

        const opened = await open(token);
        expect(opened.status).toBe(200);
        expect(opened.headers.get('cache-control')).toBe('no-store');
        const view = ((await opened.json()) as { data: PrivatePromptReceivedView }).data;
        expect(view).toMatchObject({ sender: { name: 'Brad', handle: 'brad.test' }, text: TEXT, reply: null });
        expect(view.recording?.audioUrl).toContain('sig=');

        expect((await api(`${BASE}/link/${token}/played`, { method: 'POST', headers: asUser('sara') })).status).toBe(200);
        const replyId = await replied(token);

        const after = await readAsAuthor(id);
        expect(after.openedAt).not.toBeNull();
        expect(after.playedAt).not.toBeNull();
        expect(after.expiresAt).toBeNull();
        expect(after.reply).toMatchObject({ id: replyId });
        expect(after.reply?.audioUrl).toContain('sig=');
    });

    it('works for a recipient signed in with a reply session', async () => {
        const { token } = await sent();
        expect((await open(token, asResponder('sara'))).status).toBe(200);
        expect((await reply(token, asResponder('sara'))).status).toBe(200);
    });

    it('takes one reply, and another once the first is deleted', async () => {
        const { id, token } = await sent();
        const first = await replied(token);

        const second = await reply(token);
        expect(second.status).toBe(409);
        expect((await second.json()).error.code).toBe('ALREADY_REPLIED');

        const removed = await api(`/api/v1/replies/${first}`, { method: 'DELETE', headers: asUser('sara') });
        expect(removed.status).toBe(200);
        expect((await readAsAuthor(id)).reply).toBeNull();
        expect(await replied(token)).not.toBe(first);
    });

    it('keeps one of two replies sent at once and deletes the other', async () => {
        const { id, token } = await sent();
        const statuses = (await Promise.all([reply(token), reply(token)])).map((r) => r.status).sort();
        expect(statuses).toEqual([200, 409]);

        const mine = await api('/api/v1/replies/mine', { headers: asUser('sara') });
        const { items } = ((await mine.json()) as { data: { items: { postId: string }[] } }).data;
        expect(items.map((i) => i.postId)).toEqual([(await readAsAuthor(id)).reply?.id]);
    });

    it('notifies the author and sets off nothing else', async () => {
        const { token } = await sent();
        await replied(token);

        await vi.waitFor(() => expect(pushToUser).toHaveBeenCalledTimes(1));
        expect(pushToUser).toHaveBeenCalledWith('brad', expect.objectContaining({ title: 'Sara replied to your private prompt' }));
        expect(enqueueReplyEnrichment).not.toHaveBeenCalled();
        expect(await rowCount('reply_enrichments')).toBe(0);
        expect(await rowCount('people')).toBe(0);
        expect(await rowCount('prompt_app_state')).toBe(0);
    });

    it.each([
        ['true', true],
        ['false', false],
    ])('transcribe=%s decides for both recordings', async (transcribe, has) => {
        const { id, token } = await sent({ transcribe });
        await replied(token);
        const view = await readAsAuthor(id);
        expect(view.recording?.transcript !== undefined).toBe(has);
        expect(view.reply?.transcript !== undefined).toBe(has);
    });

    it('pages through what the author sent, newest first', async () => {
        const ids: string[] = [];
        for (let i = 0; i < 3; i++) ids.unshift((await sent()).id);
        await sent({ recipient: 'did:plc:brad' }, 'mallory');

        const page = async (query: string) => {
            const res = await api(`${BASE}?limit=2${query}`, { headers: asUser('brad') });
            expect(res.status).toBe(200);
            return ((await res.json()) as { data: { items: PrivatePromptSentView[]; nextCursor: string | null } }).data;
        };
        const first = await page('');
        const second = await page(`&cursor=${encodeURIComponent(first.nextCursor!)}`);
        expect([...first.items, ...second.items].map((i) => i.id).sort()).toEqual([...ids].sort());
        expect(second.nextCursor).toBeNull();

        expect((await api(`${BASE}?cursor=nonsense`, { headers: asUser('brad') })).status).toBe(400);
    });
});

describe('who can see it', () => {
    const recipientRoutes: [string, string][] = [
        ['GET', 'prompt'],
        ['POST', 'played'],
        ['POST', 'reply'],
        ['POST', 'block'],
        ['POST', 'report'],
    ];
    const call = (method: string, token: string, action: string, headers: Record<string, string>) => {
        const path = `${BASE}/link/${token}/${action}`;
        if (action === 'reply') return api(path, { method, headers, body: recording() });
        if (action === 'report') return api(path, jsonRequest('POST', { reason: 'rude' }, headers));
        return api(path, { method, headers });
    };

    describe.each(recipientRoutes)('%s /link/{token}/%s', (method, action) => {
        it.each([
            ['another signed-in user', asUser('mallory')],
            ['another user with a reply session', asResponder('mallory')],
            ['an account with no linked identity', asUser('phone-only')],
            ['the author, who is not the recipient', asUser('brad')],
        ])('answers %s as if the link were made up', async (_who, headers) => {
            const { token } = await sent();
            const real = await comparable(await call(method, token, action, headers), token);
            const fake = await comparable(await call(method, 'made-up', action, headers), 'made-up');
            expect(real.status).toBe(404);
            expect(real).toEqual(fake);
        });

        it('answers a stranger with the link as if it were made up', async () => {
            const { token } = await sent();
            const real = await comparable(await call(method, token, action, {}), token);
            expect(real.status).toBe(401);
            expect(real).toEqual(await comparable(await call(method, 'made-up', action, {}), 'made-up'));
        });

        it('answers a blocked sender’s recipient the same way', async () => {
            const { token } = await sent();
            const later = await sent();
            expect((await call('POST', token, 'block', asUser('sara'))).status).toBe(200);
            for (const t of [token, later.token]) {
                expect((await call(method, t, action, asUser('sara'))).status).toBe(404);
            }
        });
    });

    it('tells anyone with the link only who it is from', async () => {
        const { token } = await sent();
        const res = await api(`${BASE}/link/${token}`);
        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({ sender: { name: 'Brad', handle: 'brad.test' } });
    });

    it.each([
        ['another creator', asUser('mallory'), 404],
        ['the recipient', asUser('sara'), 404],
        ['the author’s reply session', asResponder('brad'), 403],
        ['nobody', {}, 401],
    ])('keeps the author’s routes from %s', async (_who, headers, status) => {
        const { id } = await sent();
        for (const method of ['GET', 'DELETE']) {
            const real = await comparable(await api(`${BASE}/${id}`, { method, headers }), id);
            expect(real.status).toBe(status);
            expect(real).toEqual(await comparable(await api(`${BASE}/nope`, { method, headers }), 'nope'));
        }
        expect(await rowCount('private_prompts')).toBe(1);
    });

    it('never tells the author that they were blocked', async () => {
        const { id, token } = await sent();
        const before = await readAsAuthor(id);
        const view = await sent();
        await api(`${BASE}/link/${token}/block`, { method: 'POST', headers: asUser('sara') });
        await open(view.token);
        expect(await readAsAuthor(id)).toEqual({ ...before, recording: expect.anything() });
        expect((await readAsAuthor(view.id)).openedAt).toBeNull();
        expect((await send()).status).toBe(200);
    });

    it('stops opening once the author’s account is disabled', async () => {
        const { token } = await sent();
        await harness.db.query(`UPDATE users SET status = 'disabled' WHERE uid = 'brad'`);
        expect((await open(token)).status).toBe(404);
        expect((await api(`${BASE}/link/${token}`)).status).toBe(404);
    });

    it('follows the account, not the handle', async () => {
        const { token } = await sent();
        await harness.db.query(`UPDATE users SET bluesky_handle = 'renamed.test' WHERE uid = 'sara'`);
        await harness.db.query(`UPDATE users SET bluesky_handle = 'sara.test' WHERE uid = 'mallory'`);
        expect((await open(token)).status).toBe(200);
        expect((await open(token, asUser('mallory'))).status).toBe(404);
    });

    it('asks the network who a handle is, whatever our own records say', async () => {
        await harness.db.query(`UPDATE users SET bluesky_handle = 'sara.test' WHERE uid = 'mallory'`);
        const { id } = await sent();
        expect((await readAsAuthor(id)).recipient.did).toBe(SARA_DID);
    });
});

/**
 * Every other route that takes a post id must treat a private prompt, and the
 * reply to it, exactly as an id that never existed. The routes are read from the
 * OpenAPI document, so a new one is covered the day it is added.
 */
describe('every existing route', () => {
    const doc = JSON.parse(readFileSync(new URL('../../../../openapi.json', import.meta.url), 'utf8')) as {
        paths: Record<string, Record<string, unknown>>;
    };
    const POST_ID = /\{(postId|promptId|replyId)\}/;
    const routes = Object.entries(doc.paths)
        .filter(([path]) => POST_ID.test(path) && !path.startsWith(BASE))
        .flatMap(([path, item]) => Object.keys(item).map((method) => [method.toUpperCase(), path] as const));

    it('finds routes to check', () => {
        expect(routes.length).toBeGreaterThan(8);
    });

    it.each(routes)('%s %s does not admit it exists', async (method, path) => {
        const { id, token } = await sent();
        const replyId = await replied(token);
        const callers: Record<string, Record<string, string>> = {
            anonymous: {},
            stranger: asUser('mallory'),
            recipient: asUser('sara'),
            author: asUser('brad'),
        };
        // The one thing the recipient may do here is delete their own reply.
        if (method === 'DELETE' && path === '/api/v1/replies/{replyId}') delete callers.recipient;

        const request = async (target: string, headers: Record<string, string>) => {
            const url = path.replaceAll(new RegExp(POST_ID, 'g'), target).replaceAll(/\{\w+\}/g, 'x');
            const init = method === 'GET' ? { headers } : { method, headers: { 'content-type': 'application/json', ...headers }, body: '{}' };
            return comparable(await api(url, init), target);
        };
        for (const [who, headers] of Object.entries(callers)) {
            const fake = await request('never-existed', headers);
            for (const target of [id, replyId]) {
                expect({ who, ...(await request(target, headers)) }).toEqual({ who, ...fake });
            }
        }
        expect((await readAsAuthor(id)).reply?.id).toBe(replyId);
    });

    it('leaves it out of every list, for the author too', async () => {
        const { id, token } = await sent();
        const replyId = await replied(token);
        for (const [path, as] of [
            ['/api/v1/prompts', 'brad'],
            ['/api/v1/prompts/by-author/brad', 'brad'],
            ['/api/v1/prompts/by-author/brad', 'mallory'],
            ['/api/v1/replies/feed', 'brad'],
            ['/api/v1/replies/search?q=stub', 'brad'],
            ['/api/v1/exports/replies', 'brad'],
        ]) {
            const res = await api(path, { headers: asUser(as) });
            expect({ path, status: res.status }).toEqual({ path, status: 200 });
            const body = await res.text();
            expect(body).not.toContain(id);
            expect(body).not.toContain(replyId);
        }
    });

    it('takes no ordinary reply, report or audio for it', async () => {
        const { id } = await sent();
        const attempts = (target: string) => [
            api('/api/v1/replies', jsonRequest('POST', { parentPostId: target, text: 'hi' }, asUser('sara'))),
            api('/api/v1/reports', jsonRequest('POST', { subjectType: 'prompt', subjectId: target, reason: 'spam' })),
            api('/api/v1/audio/upload', {
                method: 'POST',
                headers: asUser('sara'),
                body: recording({ parentPostId: target }),
            }),
        ];
        const real = await Promise.all(attempts(id).map(async (r) => comparable(await r, id)));
        const fake = await Promise.all(attempts('nope').map(async (r) => comparable(await r, 'nope')));
        expect(real).toEqual(fake);
        expect(real.every((r) => r.status >= 400)).toBe(true);
    });

    it('lists the recipient’s reply among their own recordings, and nobody else’s', async () => {
        const { token } = await sent();
        const replyId = await replied(token);
        const mine = async (as: string) => (await api('/api/v1/replies/mine', { headers: asUser(as) })).text();
        expect(await mine('sara')).toContain(replyId);
        expect(await mine('brad')).not.toContain(replyId);
    });
});

describe('when creating goes wrong', () => {
    it('creates nothing when the space cannot be made', async () => {
        vi.mocked(client.putAntiphonySpace).mockResolvedValueOnce({ ok: false, status: 503 });
        expect((await send()).status).toBe(502);
        expect(client.uploadBlobToAntiphony).not.toHaveBeenCalled();
        expect(await rowCount('private_prompts')).toBe(0);
    });

    it.each([
        ['public', undefined],
        ['in another space', { type: SPACE_NSID.Private, skey: 'someone-else' }],
    ])('refuses audio that is already stored %s', async (_where, space) => {
        vi.mocked(client.uploadBlobToAntiphony).mockResolvedValueOnce({
            ok: true,
            status: 200,
            data: { blob: { $type: 'blob', ref: { $link: 'bafyreused' }, mimeType: 'audio/webm', size: 3 }, space },
        });
        const res = await send();
        expect(res.status).toBe(409);
        expect((await res.json()).error.code).toBe('AUDIO_ALREADY_USED');
        expect(await rowCount('private_prompts')).toBe(0);
    });

    it('deletes the post when the prompt cannot be saved', async () => {
        await harness.db.query('ALTER TABLE private_prompts RENAME TO hidden_table');
        try {
            expect((await send()).status).toBe(502);
        } finally {
            await harness.db.query('ALTER TABLE hidden_table RENAME TO private_prompts');
        }
        const left = await client.listAntiphonyPosts(null, { kind: 'prompt' }, { actingActor: 'brad', includePrivate: true });
        expect(left.data?.items).toEqual([]);
    });

    it('makes one prompt when the same request is retried', async () => {
        const headers = { 'idempotency-key': 'once' };
        const first = await (await send({}, headers)).json();
        const again = await (await send({}, headers)).json();
        expect(again).toEqual(first);
        expect(await rowCount('private_prompts')).toBe(1);
    });

    it('uses the same space again when a failed request is retried', async () => {
        const headers = { 'idempotency-key': 'retry' };
        vi.mocked(client.uploadBlobToAntiphony).mockResolvedValueOnce({ ok: false, status: 502 });
        expect((await send({}, headers)).status).toBe(502);
        expect((await send({}, headers)).status).toBe(200);
        const [first, second] = vi.mocked(client.putAntiphonySpace).mock.calls.map(([, input]) => input.skey);
        expect(second).toBe(first);
    });

    it.each([
        ['an unknown handle', { recipient: 'nobody.test' }],
        ['something that is not a handle', { recipient: '+15551234567' }],
        ['yourself', { recipient: 'did:plc:brad' }],
        ['a bad transcribe value', { transcribe: 'maybe' }],
    ])('refuses %s', async (_what, fields) => {
        expect((await send(fields)).status).toBe(400);
        expect(client.putAntiphonySpace).not.toHaveBeenCalled();
    });

    it('stops at the daily limit', async () => {
        for (let i = 0; i < 20; i++) expect((await send()).status).toBe(200);
        expect((await send()).status).toBe(429);
        expect((await send({ recipient: 'did:plc:brad' }, {}, 'mallory')).status).toBe(200);
    });
});

describe('deleting', () => {
    const everythingBy = async (uid: string) => {
        const own = await client.listAntiphonyPosts(null, {}, { actingActor: uid, includePrivate: true });
        return own.data?.items.map((p) => p.uri) ?? [];
    };

    it('take-back removes the prompt and the reply for both', async () => {
        const { id, token } = await sent();
        await replied(token);

        const res = await api(`${BASE}/${id}`, { method: 'DELETE', headers: asUser('brad') });
        expect(res.status).toBe(200);
        expect((await open(token)).status).toBe(404);
        expect((await api(`${BASE}/link/${token}`)).status).toBe(404);
        expect(await rowCount('private_prompts')).toBe(0);
        expect(await everythingBy('brad')).toEqual([]);
        expect(await everythingBy('sara')).toEqual([]);
    });

    it('leaves the prompt for another try when Antiphony fails', async () => {
        const { id } = await sent();
        vi.stubEnv('VOXPOP_ANTIPHONY_STUB', 'false');
        expect((await api(`${BASE}/${id}`, { method: 'DELETE', headers: asUser('brad') })).status).toBe(502);
        expect(await rowCount('private_prompts')).toBe(1);
    });

    it('sweeps prompts nobody opened, and only those', async () => {
        const unopened = await sent();
        const opened = await sent();
        const recent = await sent();
        expect((await open(opened.token)).status).toBe(200);
        await harness.db.query(`UPDATE private_prompts SET expires_at = now() - interval '1 hour' WHERE post_id <> $1`, [
            recent.id,
        ]);

        // Gone to the recipient before the sweep gets to it.
        expect((await open(unopened.token)).status).toBe(404);
        expect(await runTtlSweep()).toMatchObject({ privatePrompts: 1, failed: [] });
        const { rows } = await harness.db.query<{ post_id: string }>('SELECT post_id FROM private_prompts');
        expect(rows.map((r) => r.post_id).sort()).toEqual([opened.id, recent.id].sort());
        expect((await open(opened.token)).status).toBe(200);
    });

    it.each(['played', 'reply'])('counts %s as opened, so the sweep leaves it', async (action) => {
        const { id, token } = await sent();
        const body = action === 'reply' ? recording() : undefined;
        await api(`${BASE}/link/${token}/${action}`, { method: 'POST', headers: asUser('sara'), body });
        await harness.db.query(`UPDATE private_prompts SET expires_at = now() - interval '1 hour'`);
        expect(await runTtlSweep()).toMatchObject({ privatePrompts: 0 });
        expect((await readAsAuthor(id)).openedAt).not.toBeNull();
    });

    it.each(['brad', 'sara'])('erasing %s removes both sides', async (uid) => {
        const { token } = await sent();
        await replied(token);
        const other = await sent({ recipient: 'did:plc:mallory' });
        await api(`${BASE}/link/${other.token}/block`, { method: 'POST', headers: asUser('mallory') });

        const report = await eraseAccount({ uid, operatorDid: 'did:plc:op', requestId: 'r', sleep: async () => undefined });

        expect(report.privatePromptsDeleted).toBe(uid === 'brad' ? 2 : 1);
        expect(await everythingBy('sara')).toEqual([]);
        expect(await everythingBy('brad')).toHaveLength(uid === 'brad' ? 0 : 1);
        expect(await rowCount('private_prompts')).toBe(uid === 'brad' ? 0 : 1);
    });

    it('lets nobody in to a post whose row is gone', async () => {
        const { id, token } = await sent();
        await deletePrivatePromptRow(id);
        expect((await open(token)).status).toBe(404);
        expect((await api(`${BASE}/${id}`, { headers: asUser('brad') })).status).toBe(404);
    });
});

describe('reporting', () => {
    it('puts it in the operators’ queue with who sent it', async () => {
        const { listOpenReportGroups } = await import('../../../lib/ports/bindings.js');
        const { id, token } = await sent();
        const res = await api(
            `${BASE}/link/${token}/report`,
            jsonRequest('POST', { reason: 'rude', details: 'please stop' }, asUser('sara')),
        );
        expect(res.status).toBe(200);
        expect(await listOpenReportGroups(10)).toMatchObject([
            { subjectId: id, reasons: { rude: 1 }, details: ['please stop'], privateAuthorUid: 'brad' },
        ]);
    });
});
