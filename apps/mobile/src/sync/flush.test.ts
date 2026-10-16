import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import type { InboxRow, OutboxRow, ScreeningRow } from '@/db';
import { flushOutbox } from './flush';
import type { OutboxEntity, SyncDeps } from './ports';

/**
 * The outbox flush — routing, and the retry policy that decides whether a write
 * survives a bad network.
 *
 * This is the part of the app most likely to silently lose a user's write, and
 * `flush.ts` is pure precisely so it can be driven from here. The two things
 * worth pinning hardest:
 *
 *   - a transient failure must NOT spend an attempt (five tunnels would
 *     otherwise retire five real edits), and
 *   - a permanent failure MUST spend one, and must not block the row behind it.
 */

const T = 1_700_000_000_000;

class FakeApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
    }
}

function screeningRow(overrides: Partial<ScreeningRow> = {}): ScreeningRow {
    return {
        id: 'rule-1',
        owner_id: 'uid-owner',
        e164: '+14155550101',
        label: 'Mom',
        action: 'allow',
        source: 'manual',
        expires_at: null,
        created_at: T,
        updated_at: T,
        ...overrides,
    };
}

function outboxRow(overrides: Partial<OutboxRow> = {}): OutboxRow {
    return {
        id: 1,
        entity: 'screening',
        op: 'upsert',
        entity_id: 'rule-1',
        payload: JSON.stringify(screeningRow()),
        created_at: T,
        attempts: 0,
        last_error: null,
        ...overrides,
    };
}

/** A rule as the BFF serializes it — camelCase, ISO timestamps. */
function wireRule(overrides: Record<string, unknown> = {}) {
    return {
        id: 'rule-1',
        ownerId: 'uid-owner',
        e164: '+14155550101',
        label: 'Mom',
        action: 'allow',
        source: 'manual',
        expiresAt: null,
        createdAt: new Date(T).toISOString(),
        ...overrides,
    };
}

interface Recorded {
    method: 'get' | 'post' | 'patch' | 'delete';
    path: string;
    body?: unknown;
}

/**
 * A `SyncDeps` whose transport is a scripted queue and whose stores record what
 * they were told. `responses` is consumed in call order; a function entry throws
 * or returns, anything else resolves as-is.
 */
function makeDeps(options: {
    rows?: OutboxRow[];
    responses?: (unknown | (() => unknown))[];
}) {
    const calls: Recorded[] = [];
    const removed: number[] = [];
    const failures: { id: number; error: string }[] = [];
    const rekeys: { from: string; to: string }[] = [];
    const responses = [...(options.responses ?? [])];

    function respond(method: Recorded['method'], path: string, body?: unknown): Promise<unknown> {
        calls.push({ method, path, body });
        const next = responses.shift();
        if (typeof next === 'function') {
            // Thrown synchronously inside a promise so the caller's `await`
            // rejects, exactly as a rejected fetch would.
            return Promise.resolve().then(() => (next as () => unknown)());
        }
        return Promise.resolve(next);
    }

    const deps: SyncDeps = {
        now: () => T,
        transport: {
            get: (path) => respond('get', path),
            post: (path, body) => respond('post', path, body),
            patch: (path, body) => respond('patch', path, body),
            delete: (path) => respond('delete', path),
        },
        outbox: {
            pending: () => options.rows ?? [],
            remove: (id) => void removed.push(id),
            markFailed: (id, error) => void failures.push({ id, error }),
            unflushedEntityIds: (_entity: OutboxEntity) => new Set<string>(),
        },
        screening: {
            listCached: () => [],
            applyPulled: () => undefined,
            rekeyRule: (from, to) => void rekeys.push({ from, to }),
        },
        inbox: {
            upsertCached: (_rows: InboxRow[]) => undefined,
        },
    };

    return { deps, calls, removed, failures, rekeys };
}

describe('flushOutbox — screening', () => {
    it('PATCHes a rule the server already knows', async () => {
        const { deps, calls, removed } = makeDeps({
            rows: [outboxRow()],
            responses: [wireRule()],
        });

        const result = await flushOutbox(deps);

        expect(result).toEqual({ flushed: 1, failed: 0, stalled: false });
        expect(calls).toEqual([
            {
                method: 'patch',
                path: '/users/me/screening/rule-1',
                // `source` is deliberately absent — the input codec has no field
                // for it and the BFF stamps `manual` on API-created rules.
                body: { e164: '+14155550101', label: 'Mom', action: 'allow', expiresAt: null },
            },
        ]);
        expect(removed).toEqual([1]);
    });

    it('POSTs on 404 and re-keys onto the id the server minted', async () => {
        // A rule created offline carries a locally-minted id, so its first
        // flush is the one that discovers the server has never seen it.
        const { deps, calls, rekeys, removed } = makeDeps({
            rows: [outboxRow({ entity_id: 'local-abc' })],
            responses: [
                () => {
                    throw new FakeApiError('No such rule', 404);
                },
                wireRule({ id: 'server-xyz' }),
            ],
        });

        const result = await flushOutbox(deps);

        expect(result.flushed).toBe(1);
        expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
            'patch /users/me/screening/local-abc',
            'post /users/me/screening',
        ]);
        expect(rekeys).toEqual([{ from: 'local-abc', to: 'server-xyz' }]);
        expect(removed).toEqual([1]);
    });

    it('re-keys the second queued edit to the same offline rule in-memory', async () => {
        // `rekeyRule` rewrites the outbox in SQLite, but this pass already read
        // its rows. Without the in-memory remap the second edit would PATCH the
        // dead local id, 404, POST again — and the user would end up with two
        // rules for one number.
        const { deps, calls } = makeDeps({
            rows: [
                outboxRow({ id: 1, entity_id: 'local-abc' }),
                outboxRow({ id: 2, entity_id: 'local-abc' }),
            ],
            responses: [
                () => {
                    throw new FakeApiError('No such rule', 404);
                },
                wireRule({ id: 'server-xyz' }),
                wireRule({ id: 'server-xyz' }),
            ],
        });

        await flushOutbox(deps);

        expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
            'patch /users/me/screening/local-abc',
            'post /users/me/screening',
            'patch /users/me/screening/server-xyz',
        ]);
    });

    it('treats a 404 on delete as success', async () => {
        // Already gone is the outcome we wanted. Also covers deleting a rule
        // created offline that never flushed.
        const { deps, removed, failures } = makeDeps({
            rows: [outboxRow({ op: 'delete' })],
            responses: [
                () => {
                    throw new FakeApiError('No such rule', 404);
                },
            ],
        });

        const result = await flushOutbox(deps);

        expect(result).toEqual({ flushed: 1, failed: 0, stalled: false });
        expect(removed).toEqual([1]);
        expect(failures).toEqual([]);
    });

    it('percent-encodes the rule id into the path', async () => {
        const { deps, calls } = makeDeps({
            rows: [outboxRow({ op: 'delete', entity_id: 'a/b?c' })],
            responses: [null],
        });

        await flushOutbox(deps);

        expect(calls[0].path).toBe('/users/me/screening/a%2Fb%3Fc');
    });
});

describe('flushOutbox — crm_enrichment', () => {
    it('POSTs the delta to the people notes route', async () => {
        // NOT the bulk relationships endpoint the spec assumes — that one is
        // unbuilt (§ 7 item 2). See `crm-wire.ts`.
        const { deps, calls, removed } = makeDeps({
            rows: [
                outboxRow({
                    entity: 'crm_enrichment',
                    entity_id: 'uid-target',
                    payload: JSON.stringify({ notes: 'met at the conference' }),
                }),
            ],
            responses: [null],
        });

        const result = await flushOutbox(deps);

        expect(result.flushed).toBe(1);
        expect(calls).toEqual([
            {
                method: 'post',
                path: '/people/uid-target/notes',
                body: { notes: 'met at the conference' },
            },
        ]);
        expect(removed).toEqual([1]);
    });

    it('sends a partial delta so a notes edit cannot clear tags', async () => {
        // The endpoint is a merge-write; the payload has to stay partial or the
        // absent keys become "set these to empty" on the server.
        const { deps, calls } = makeDeps({
            rows: [
                outboxRow({
                    entity: 'crm_enrichment',
                    entity_id: 'uid-target',
                    payload: JSON.stringify({ tags: ['investor'] }),
                }),
            ],
            responses: [null],
        });

        await flushOutbox(deps);

        expect(calls[0].body).toEqual({ tags: ['investor'] });
    });

    it('reads before writing on a merge, and keeps both notes', async () => {
        // The promotion of a note written while the contact had no Vox Pop
        // account. `notes` is a whole-field overwrite, so posting the local text
        // blind would delete whatever the same account wrote elsewhere.
        const { deps, calls } = makeDeps({
            rows: [
                outboxRow({
                    entity: 'crm_enrichment',
                    op: 'merge',
                    entity_id: 'uid-target',
                    payload: JSON.stringify({
                        notes: 'plumber, quoted £400',
                        tags: ['trades', 'Investor'],
                    }),
                }),
            ],
            responses: [
                { notes: 'met at the conference', tags: ['investor'], displayName: 'Ada' },
                null,
            ],
        });

        const result = await flushOutbox(deps);

        expect(result.flushed).toBe(1);
        expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
            'get /people/uid-target/notes',
            'post /people/uid-target/notes',
        ]);
        expect(calls[1].body).toEqual({
            // Concatenated: neither text is a revision of the other.
            notes: 'met at the conference\n\nplumber, quoted £400',
            // Unioned, and the server's spelling of the case collision wins.
            tags: ['investor', 'trades'],
        });
    });

    it('names both fields on a merge, even when one side is empty', async () => {
        // The merged value IS the answer for both fields, and omitting a field
        // on a merge-write means "leave it" — which here would silently drop
        // half the promotion.
        const { deps, calls } = makeDeps({
            rows: [
                outboxRow({
                    entity: 'crm_enrichment',
                    op: 'merge',
                    entity_id: 'uid-target',
                    payload: JSON.stringify({ notes: 'note only, no tags' }),
                }),
            ],
            responses: [{ notes: '', tags: ['kept'], displayName: '' }, null],
        });

        await flushOutbox(deps);

        expect(calls[1].body).toEqual({ notes: 'note only, no tags', tags: ['kept'] });
    });

    it('leaves displayName alone on a merge', async () => {
        // The device never authors it, so the merge has no opinion — and a
        // merge-write leaves an unnamed field exactly as it is.
        const { deps, calls } = makeDeps({
            rows: [
                outboxRow({
                    entity: 'crm_enrichment',
                    op: 'merge',
                    entity_id: 'uid-target',
                    payload: JSON.stringify({ notes: 'x' }),
                }),
            ],
            responses: [{ notes: '', tags: [], displayName: 'Ada Lovelace' }, null],
        });

        await flushOutbox(deps);

        expect(calls[1].body).not.toHaveProperty('displayName');
    });

    it('sends the local note unchanged when the server has none', async () => {
        const { deps, calls } = makeDeps({
            rows: [
                outboxRow({
                    entity: 'crm_enrichment',
                    op: 'merge',
                    entity_id: 'uid-target',
                    payload: JSON.stringify({ notes: 'local only' }),
                }),
            ],
            responses: [{ notes: '', tags: [], displayName: '' }, null],
        });

        await flushOutbox(deps);

        expect(calls[1].body).toEqual({ notes: 'local only', tags: [] });
    });

    it('does not write when the read fails, so a merge cannot half-apply', async () => {
        // If the GET is unreachable the pass stalls with the row intact. Posting
        // the local text anyway is the one thing that would lose the server's
        // copy, which is exactly what the read exists to protect.
        const { deps, calls, failures } = makeDeps({
            rows: [
                outboxRow({
                    entity: 'crm_enrichment',
                    op: 'merge',
                    entity_id: 'uid-target',
                    payload: JSON.stringify({ notes: 'local only' }),
                }),
            ],
            responses: [
                () => {
                    throw new TypeError('Network request failed');
                },
            ],
        });

        const result = await flushOutbox(deps);

        expect(result).toEqual({ flushed: 0, failed: 0, stalled: true });
        expect(calls).toHaveLength(1);
        expect(failures).toEqual([]);
    });

    it('expresses a delete as a clearing merge-write', async () => {
        const { deps, calls } = makeDeps({
            rows: [
                outboxRow({
                    entity: 'crm_enrichment',
                    op: 'delete',
                    entity_id: 'uid-target',
                    payload: '{}',
                }),
            ],
            responses: [null],
        });

        await flushOutbox(deps);

        // The label is deliberately untouched — clearing someone's name is a
        // different action from clearing your notes about them.
        expect(calls[0].body).toEqual({ notes: '', tags: [] });
    });
});

describe('flushOutbox — failure policy', () => {
    it('does not spend an attempt when the server was unreachable', async () => {
        // The whole reason `classifyFailure` exists: five lift rides must not
        // retire five real edits.
        const { deps, failures, removed } = makeDeps({
            rows: [outboxRow()],
            responses: [
                () => {
                    throw new TypeError('Network request failed');
                },
            ],
        });

        const result = await flushOutbox(deps);

        expect(result).toEqual({ flushed: 0, failed: 0, stalled: true });
        expect(failures).toEqual([]);
        expect(removed).toEqual([]);
    });

    it('stops the pass on the first unreachable row', async () => {
        // Walking the rest of the queue to rediscover the same outage would
        // spend nothing but battery — and, if it counted, five attempts a row.
        const { deps, calls } = makeDeps({
            rows: [outboxRow({ id: 1 }), outboxRow({ id: 2 }), outboxRow({ id: 3 })],
            responses: [
                () => {
                    throw new FakeApiError('Bad gateway', 502);
                },
            ],
        });

        const result = await flushOutbox(deps);

        expect(result.stalled).toBe(true);
        expect(calls).toHaveLength(1);
    });

    it('treats a throttle as transient', async () => {
        // `POST /people/{uid}/notes` is capped at 20/min, so flushing a long
        // offline session walks straight into it. Counting that would retire a
        // backlog for being a backlog.
        const { deps, failures } = makeDeps({
            rows: [outboxRow()],
            responses: [
                () => {
                    throw new FakeApiError('Rate limit exceeded', 429);
                },
            ],
        });

        expect((await flushOutbox(deps)).stalled).toBe(true);
        expect(failures).toEqual([]);
    });

    it('spends an attempt when the server refuses, and keeps going', async () => {
        const { deps, failures, removed } = makeDeps({
            rows: [outboxRow({ id: 1 }), outboxRow({ id: 2 })],
            responses: [
                () => {
                    throw new FakeApiError('Must be an E.164 phone number', 400);
                },
                wireRule(),
            ],
        });

        const result = await flushOutbox(deps);

        expect(result).toEqual({ flushed: 1, failed: 1, stalled: false });
        expect(failures).toEqual([{ id: 1, error: '400: Must be an E.164 phone number' }]);
        // The healthy row behind the broken one still went out — the reason
        // `MAX_ATTEMPTS` exists at all.
        expect(removed).toEqual([2]);
    });

    it('treats an unparseable response as permanent', async () => {
        // Retrying the identical request produces the identical unparseable
        // answer, so looping on it would never terminate.
        const { deps, failures, removed } = makeDeps({
            rows: [outboxRow()],
            responses: [{ id: 'rule-1' }],
        });

        const result = await flushOutbox(deps);

        expect(result).toEqual({ flushed: 0, failed: 1, stalled: false });
        expect(failures).toHaveLength(1);
        expect(removed).toEqual([]);
    });

    it('fails a malformed payload rather than sending it', async () => {
        const { deps, calls, failures } = makeDeps({
            rows: [outboxRow({ payload: '{"e164":' })],
        });

        const result = await flushOutbox(deps);

        expect(result.failed).toBe(1);
        expect(calls).toEqual([]);
        expect(failures).toHaveLength(1);
    });

    it('fails a CRM row with no target uid rather than stalling on it', async () => {
        // A contact with no resolved Vox Pop uid has nothing to annotate
        // server-side. Classified permanent so it burns down to the stuck list
        // instead of stopping every pass at the same unroutable row.
        const { deps, calls, failures } = makeDeps({
            rows: [outboxRow({ entity: 'crm_enrichment', entity_id: '', payload: '{}' })],
        });

        const result = await flushOutbox(deps);

        expect(result).toEqual({ flushed: 0, failed: 1, stalled: false });
        expect(calls).toEqual([]);
        expect(failures).toHaveLength(1);
    });

    it('drops a row whose entity this build cannot route', async () => {
        // A row queued by a newer build. Dropping it is what keeps it from
        // sitting at the head of the queue forever.
        const { deps, removed, calls } = makeDeps({
            rows: [outboxRow({ entity: 'something_new' })],
        });

        const result = await flushOutbox(deps);

        expect(removed).toEqual([1]);
        expect(calls).toEqual([]);
        // Dropped, not flushed — nothing reached a backend.
        expect(result.flushed).toBe(0);
    });
});

describe('flushOutbox — response validation', () => {
    it('parses every wire response at the boundary', async () => {
        // Guards the claim in the header: no casts, Zod at the edge. A 200
        // carrying the wrong shape means we are not talking to the endpoint we
        // think we are, and that has to surface here.
        const { deps } = makeDeps({
            rows: [outboxRow()],
            responses: [wireRule({ action: 'maybe' })],
        });

        const result = await flushOutbox(deps);

        expect(result.failed).toBe(1);
    });

    it('accepts an epoch-ms expiry as readily as an ISO string', async () => {
        const { deps } = makeDeps({
            rows: [outboxRow()],
            responses: [wireRule({ expiresAt: T + 86_400_000, createdAt: T })],
        });

        expect((await flushOutbox(deps)).flushed).toBe(1);
    });

    it('sends a time-boxed exception as epoch-ms', async () => {
        // The codec's union takes a number or an ISO string and refines away
        // anything `new Date()` can't parse.
        const expiry = T + 3_600_000;
        const { deps, calls } = makeDeps({
            rows: [outboxRow({ payload: JSON.stringify(screeningRow({ expires_at: expiry })) })],
            responses: [wireRule({ expiresAt: expiry })],
        });

        await flushOutbox(deps);

        expect(z.number().parse((calls[0].body as { expiresAt: unknown }).expiresAt)).toBe(expiry);
    });
});
