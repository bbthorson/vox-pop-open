import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { createPgHarness } from '../adapters/outbound/postgres/testing/harness.js';

const harness = await createPgHarness();
vi.mock('./neon.js', () => harness.neonModule());

const {
    fetchAtprotoProfiles,
    fetchAtprotoRelationships,
    runAtprotoGraphRefreshSweep,
} = await import('./atproto-follow-graph.js');
const {
    readAtprotoGraphCache,
    upsertAtprotoProfiles,
    upsertAtprotoRelationships,
} = await import('../adapters/outbound/postgres/atproto-graph-cache.js');

beforeEach(async () => {
    await harness.reset();
});
afterAll(() => harness.close());

describe('atproto-follow-graph AppView client', () => {
    it('batches getRelationships in chunks of 30 with redirect: manual', async () => {
        const dids = Array.from({ length: 35 }, (_, i) => `did:plc:user${i}`);
        const calls: Array<{ url: string; redirect?: RequestRedirect }> = [];
        const fakeFetch: typeof fetch = async (input, init) => {
            const url = String(input);
            calls.push({ url, redirect: init?.redirect });
            const params = new URL(url).searchParams;
            const others = params.getAll('others');
            return new Response(
                JSON.stringify({
                    relationships: others.map((did, idx) => ({
                        did,
                        ...(idx === 0 ? { following: 'at://x/1', followedBy: 'at://y/1' } : {}),
                    })),
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            );
        };

        const rows = await fetchAtprotoRelationships('did:plc:creator', dids, fakeFetch);
        expect(calls).toHaveLength(2);
        expect(calls.every((c) => c.redirect === 'manual')).toBe(true);
        expect(rows).toHaveLength(35);
        expect(rows[0]).toEqual({ targetDid: 'did:plc:user0', followsYou: true, youFollow: true });
        expect(rows[1]).toEqual({ targetDid: 'did:plc:user1', followsYou: false, youFollow: false });
    });

    it('batches getProfiles in chunks of 25, enforces CDN avatar host, and omits follower counts', async () => {
        const dids = Array.from({ length: 27 }, (_, i) => `did:plc:p${i}`);
        const calls: Array<{ url: string; redirect?: RequestRedirect }> = [];
        const fakeFetch: typeof fetch = async (input, init) => {
            const url = String(input);
            calls.push({ url, redirect: init?.redirect });
            const actors = new URL(url).searchParams.getAll('actors');
            return new Response(
                JSON.stringify({
                    profiles: actors.map((did, idx) => ({
                        did,
                        displayName: `Display ${did}`,
                        description: 'Bio line',
                        avatar:
                            idx === 0
                                ? 'https://cdn.bsky.app/img/avatar/plain/did:plc:p0/abc@jpeg'
                                : 'https://evil.example/avatar.png',
                        followersCount: 99999,
                        followsCount: 123,
                    })),
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            );
        };

        const rows = await fetchAtprotoProfiles(dids, fakeFetch);
        expect(calls).toHaveLength(2);
        expect(calls.every((c) => c.redirect === 'manual')).toBe(true);
        expect(rows).toHaveLength(27);
        expect(rows[0].avatarUrl).toBe('https://cdn.bsky.app/img/avatar/plain/did:plc:p0/abc@jpeg');
        expect(rows[1].avatarUrl).toBeUndefined();
        expect(rows[0]).not.toHaveProperty('followersCount');
        expect(rows[0]).not.toHaveProperty('followsCount');
    });
});

describe('atproto-graph-cache Postgres store', () => {
    it('returns cached rows, reports stale entries after 24h, and refreshes active rows on cron', async () => {
        await upsertAtprotoRelationships('did:plc:creator', [
            { targetDid: 'did:plc:fresh', followsYou: true, youFollow: false },
            { targetDid: 'did:plc:stale', followsYou: false, youFollow: true },
        ]);
        await upsertAtprotoProfiles([
            { did: 'did:plc:fresh', displayName: 'Fresh', bio: 'Hi' },
            { did: 'did:plc:stale', displayName: 'Old', bio: 'Old bio' },
        ]);

        // Backdate `stale` rows by 2 days (still within 7-day active window).
        await harness.db.query(
            `UPDATE atproto_relationships SET fetched_at = now() - interval '2 days' WHERE target_did = 'did:plc:stale'`,
        );
        await harness.db.query(
            `UPDATE atproto_profiles_cache SET fetched_at = now() - interval '2 days' WHERE did = 'did:plc:stale'`,
        );

        const cached = await readAtprotoGraphCache('did:plc:creator', [
            'did:plc:fresh',
            'did:plc:stale',
            'did:plc:missing',
        ]);
        expect(cached.relationships.get('did:plc:fresh')).toEqual({ followsYou: true, youFollow: false });
        expect(cached.relationships.get('did:plc:stale')).toEqual({ followsYou: false, youFollow: true });
        expect(cached.staleRelationshipDids.sort()).toEqual(['did:plc:missing', 'did:plc:stale']);
        expect(cached.staleProfileDids.sort()).toEqual(['did:plc:missing', 'did:plc:stale']);

        const fakeFetch: typeof fetch = async (input) => {
            const url = String(input);
            if (url.includes('getRelationships')) {
                return new Response(
                    JSON.stringify({
                        relationships: [{ did: 'did:plc:stale', following: 'at://1', followedBy: 'at://2' }],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                );
            }
            return new Response(
                JSON.stringify({
                    profiles: [{ did: 'did:plc:stale', displayName: 'Updated', description: 'New bio' }],
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            );
        };

        const swept = await runAtprotoGraphRefreshSweep(fakeFetch);
        expect(swept).toEqual({
            actorsRefreshed: 1,
            relationshipsRefreshed: 1,
            profilesRefreshed: 1,
        });

        const after = await readAtprotoGraphCache('did:plc:creator', ['did:plc:stale']);
        expect(after.relationships.get('did:plc:stale')).toEqual({ followsYou: true, youFollow: true });
        expect(after.profiles.get('did:plc:stale')).toEqual({ displayName: 'Updated', bio: 'New bio' });
        expect(after.staleRelationshipDids).toEqual([]);
        expect(after.staleProfileDids).toEqual([]);
    });
});
