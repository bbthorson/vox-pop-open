import { describe, it, expect } from 'vitest';
import type { InboxRow, OutboxRow, ScreeningRow } from '@/db';
import type { OutboxEntity, SyncDeps } from './ports';
import { pullDeltas } from './pull';

/**
 * The delta pull — which endpoints it reads, and what it is allowed to
 * overwrite.
 *
 * The inbox half is the one worth guarding: `is_unread` is cleared locally the
 * instant a voicemail is opened, and a pull that clobbered it would put the
 * unread dot straight back. That protection lives in `reconcileCachedRow`, so
 * these tests check that the pull actually goes through it rather than
 * re-implementing a merge of its own.
 */

const T = 1_700_000_000_000;

function screeningWire(overrides: Record<string, unknown> = {}) {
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

function replyWire(overrides: Record<string, unknown> = {}) {
    return {
        uri: 'at://did:plc:caller/dev.antiphony.audio.post/reply-1',
        cid: 'bafy-1',
        authorId: 'did:plc:caller',
        author: { id: 'did:plc:caller', displayName: 'Alice', handle: 'alice.test' },
        record: {
            text: '',
            reply: {
                root: { uri: 'at://did:plc:owner/dev.antiphony.audio.post/prompt-1' },
                parent: { uri: 'at://did:plc:owner/dev.antiphony.audio.post/prompt-1' },
            },
            createdAt: new Date(T).toISOString(),
        },
        embed: { url: 'https://cdn.example/a.webm', durationMs: 4200 },
        isRead: false,
        status: 'live',
        ...overrides,
    };
}

function makeDeps(options: {
    screeningResponse?: unknown | (() => unknown);
    feedResponse?: unknown | (() => unknown);
    cachedRules?: ScreeningRow[];
    unflushed?: string[];
    now?: number;
}) {
    const paths: string[] = [];
    const applied: { upserts: readonly ScreeningRow[]; deleteIds: readonly string[] }[] = [];
    const inboxWrites: InboxRow[][] = [];

    function resolve(value: unknown): Promise<unknown> {
        return typeof value === 'function'
            ? Promise.resolve().then(() => (value as () => unknown)())
            : Promise.resolve(value);
    }

    const deps: SyncDeps = {
        now: () => options.now ?? T,
        transport: {
            get: (path) => {
                paths.push(path);
                return path.startsWith('/users/me/screening')
                    ? resolve(options.screeningResponse ?? [])
                    : resolve(options.feedResponse ?? { items: [], nextCursor: null });
            },
            post: () => Promise.resolve(null),
            patch: () => Promise.resolve(null),
            delete: () => Promise.resolve(null),
        },
        outbox: {
            pending: (): OutboxRow[] => [],
            remove: () => undefined,
            markFailed: () => undefined,
            unflushedEntityIds: (_entity: OutboxEntity) => new Set(options.unflushed ?? []),
        },
        screening: {
            listCached: () => options.cachedRules ?? [],
            applyPulled: (upserts, deleteIds) => void applied.push({ upserts, deleteIds }),
            rekeyRule: () => undefined,
        },
        inbox: {
            upsertCached: (rows) => void inboxWrites.push(rows),
        },
    };

    return { deps, paths, applied, inboxWrites };
}

describe('pullDeltas — sources', () => {
    it('reads the allowlist and the whole-inbox feed', async () => {
        const { deps, paths } = makeDeps({});

        await pullDeltas(deps);

        expect(paths[0]).toBe('/users/me/screening');
        // `all`, not the inbox's default `live`: this pull serves the cache, so
        // it wants the superset every filtered view renders from.
        expect(paths[1]).toContain('/replies/feed');
        expect(paths[1]).toContain('status=all');
    });

    it('does not pull crm_enrichment_mirror', async () => {
        // Not an omission: § 7 item 2's bulk list/delta endpoint is unbuilt, and
        // the per-target route would be one GET per mirrored contact on every
        // foreground. See `crm-wire.ts`.
        const { deps, paths } = makeDeps({});

        await pullDeltas(deps);

        expect(paths.some((p) => p.startsWith('/people/'))).toBe(false);
    });
});

describe('pullDeltas — screening', () => {
    it('stamps incoming rules with the request time, not the response time', async () => {
        // The conflict policy in one line: the server's answer is dated to the
        // latest instant it is known to have held, so a local edit made during
        // the flight carries a later stamp and survives.
        const requestedAt = T + 4242;
        const { deps, applied } = makeDeps({
            now: requestedAt,
            screeningResponse: [screeningWire()],
        });

        await pullDeltas(deps);

        expect(applied[0].upserts[0].updated_at).toBe(requestedAt);
    });

    it('projects the wire shape onto a cache row', async () => {
        const expiry = T + 3_600_000;
        const { deps, applied } = makeDeps({
            screeningResponse: [
                screeningWire({ label: null, action: 'screen', expiresAt: new Date(expiry).toISOString() }),
            ],
        });

        await pullDeltas(deps);

        expect(applied[0].upserts[0]).toMatchObject({
            id: 'rule-1',
            owner_id: 'uid-owner',
            e164: '+14155550101',
            label: null,
            action: 'screen',
            source: 'manual',
            expires_at: expiry,
            created_at: T,
        });
    });

    it('passes the unflushed ids through as the protected set for the merge', async () => {
        const cached: ScreeningRow = {
            id: 'rule-1',
            owner_id: 'uid-owner',
            e164: '+14155550101',
            label: 'Blocked',
            action: 'screen',
            source: 'manual',
            expires_at: null,
            created_at: T,
            updated_at: T - 60_000,
        };
        const { deps, applied } = makeDeps({
            cachedRules: [cached],
            unflushed: ['rule-1'],
            screeningResponse: [screeningWire({ action: 'allow', label: 'Mom' })],
        });

        await pullDeltas(deps);

        expect(applied[0]).toEqual({ upserts: [], deleteIds: [] });
    });

    it('reports a malformed allowlist without taking the inbox down with it', async () => {
        // The two sources are unrelated backends' worth of unrelated data.
        const { deps, inboxWrites, applied } = makeDeps({
            screeningResponse: [{ id: 'rule-1' }],
            feedResponse: { items: [replyWire()], nextCursor: null },
        });

        const result = await pullDeltas(deps);

        expect(applied).toEqual([]);
        expect(inboxWrites[0]).toHaveLength(1);
        // A parse failure is a contract mismatch, not a network condition — no
        // point backing off over it.
        expect(result.stalled).toBe(false);
    });
});

describe('pullDeltas — inbox', () => {
    it('hands the page to upsertCached rather than merging itself', async () => {
        // `inbox_cache` already carries a stronger per-field policy than
        // timestamp LWW (`local_dirty` convergence-by-agreement). The pull's job
        // is to project the wire and get out of its way — layering a second
        // policy on top is what would resurrect a cleared unread dot.
        const { deps, inboxWrites } = makeDeps({
            feedResponse: { items: [replyWire()], nextCursor: null },
        });

        const result = await pullDeltas(deps);

        expect(inboxWrites).toHaveLength(1);
        expect(inboxWrites[0][0]).toMatchObject({
            id: 'reply-1',
            prompt_id: 'prompt-1',
            caller_uid: 'did:plc:caller',
            caller_label: 'Alice',
            is_unread: 1,
            status: 'live',
            // Always null off the wire: a freshly pulled row carries no
            // unconfirmed local write by definition.
            local_dirty: null,
        });
        expect(result.pulled).toBe(1);
    });
});

describe('pullDeltas — failure policy', () => {
    it('stalls when a source is unreachable', async () => {
        const { deps } = makeDeps({
            screeningResponse: () => {
                throw new TypeError('Network request failed');
            },
        });

        expect((await pullDeltas(deps)).stalled).toBe(true);
    });

    it('stalls on a 5xx but not on a 4xx', async () => {
        const serverError = Object.assign(new Error('boom'), { status: 503 });
        const refused = Object.assign(new Error('nope'), { status: 403 });

        const stalling = makeDeps({
            screeningResponse: () => {
                throw serverError;
            },
        });
        const refusing = makeDeps({
            screeningResponse: () => {
                throw refused;
            },
        });

        expect((await pullDeltas(stalling.deps)).stalled).toBe(true);
        // A pull authors nothing, so a refusal has no write to retire — the
        // mirror simply keeps the values it had.
        expect((await pullDeltas(refusing.deps)).stalled).toBe(false);
    });
});
