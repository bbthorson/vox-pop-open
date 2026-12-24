import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthStore, createAtprotoAuth, SignInEvent } from '@bbthorson/atproto-cf-auth/server';
import { ATGRP_DIALECT } from './dialect.js';

/**
 * What the callback accepts as an org's group. The OAuth library is faked at
 * its edge: these tests hand `onSignIn` a finished sign-in and choose what the
 * restored session says about the host and the grant.
 */

type AuthOptions = Parameters<typeof createAtprotoAuth>[0];
let options: AuthOptions;
const restore = vi.fn();
vi.mock('@bbthorson/atproto-cf-auth/server', async (orig) => ({
    ...(await orig<typeof import('@bbthorson/atproto-cf-auth/server')>()),
    createAtprotoAuth: (o: AuthOptions) => {
        options = o;
        return { restore };
    },
}));

vi.mock('../ports/bindings.js', () => ({
    createGroupOAuthStore: vi.fn(),
    deleteOrgGroup: vi.fn(),
    getOrgGroup: vi.fn(),
    getOrgGroupByDid: vi.fn(),
    updateOrgGroupSessionStatus: vi.fn(),
    upsertOrgGroup: vi.fn(),
}));
const drain = vi.fn(async () => ({ drained: 0, failed: 0, remaining: 0 }));
vi.mock('./queue.js', () => ({ drainOrgGroupWriteQueue: drain }));

const store = await import('../ports/bindings.js');
const { disconnectOrgGroup, getGroupOAuthClient, verifyOrgGroupSession } = await import('./oauth.js');

type OrgGroup = NonNullable<Awaited<ReturnType<typeof store.getOrgGroup>>>;

const GROUP = 'did:plc:group';
const HOST = 'https://groups.voxpop.audio';
const deleted: string[] = [];
const stored = new Map<string, string>();
const authStore: AuthStore = {
    get: async (key) => stored.get(key),
    set: async (key, value) => void stored.set(key, value),
    delete: async (key) => {
        deleted.push(key);
        stored.delete(key);
    },
};
const signOut = vi.fn(async () => undefined);
const runAfterResponse = vi.fn();

const session = (scope = ATGRP_DIALECT.groupSessionScope, aud = HOST) => ({
    getTokenInfo: async () => ({ scope, aud, iss: aud }),
    signOut,
});

/** Finish a sign-in and return where the browser is sent. */
async function signIn(context: Record<string, unknown> = {}): Promise<URLSearchParams> {
    getGroupOAuthClient({ store: authStore, runAfterResponse });
    const event = {
        user: { did: GROUP, handle: 'acme.groups.voxpop.audio' },
        request: new Request('https://api.voxpop.audio/api/v1/group-oauth/callback'),
        flow: { context: { orgId: 'org-1', orgSlug: 'acme', mode: 'link', authorizedByUserId: 'u-1', ...context } },
    } as unknown as SignInEvent;
    const res = (await options.onSignIn!(event)) as Response;
    return new URL(res.headers.get('Location')!).searchParams;
}

beforeEach(() => {
    vi.stubEnv('ATPROTO_GROUP_OAUTH_SECRET', 'a'.repeat(48));
    vi.stubEnv('ATPROTO_GROUP_HOST_URL', HOST);
    vi.stubEnv('ATPROTO_GROUP_LINKING', 'enabled');
    deleted.length = 0;
    stored.clear();
    signOut.mockClear();
    vi.mocked(store.upsertOrgGroup).mockClear();
    vi.mocked(store.updateOrgGroupSessionStatus).mockClear();
    vi.mocked(store.getOrgGroupByDid).mockResolvedValue(null);
    runAfterResponse.mockClear();
    restore.mockResolvedValue(session());
});

describe('the group OAuth callback', () => {
    it('links a group on an allowed host, and keeps the queue drain alive past the response', async () => {
        expect((await signIn()).get('group')).toBe('connected');
        expect(store.upsertOrgGroup).toHaveBeenCalledWith(
            expect.objectContaining({ orgId: 'org-1', groupDid: GROUP, groupHostUrl: HOST }),
        );
        await runAfterResponse.mock.calls[0][0];
        expect(drain).toHaveBeenCalledWith('org-1', { origin: 'https://api.voxpop.audio' });
        expect(deleted).toEqual([]);
    });

    it.each([
        ['linking is off', 'linking_disabled', () => vi.stubEnv('ATPROTO_GROUP_LINKING', '')],
        ["the account is on another host, as a person's is", 'host_not_allowed', () => restore.mockResolvedValue(session(undefined, 'https://bsky.social'))],
        ['the host granted less than was asked', 'scope_not_granted', () => restore.mockResolvedValue(session('atproto repo:dev.antiphony.audio.post'))],
        ['the session cannot be read back', 'session_unavailable', () => restore.mockRejectedValue(new Error('gone'))],
    ])('refuses when %s, and keeps no session', async (_name, code, arrange) => {
        arrange();

        expect((await signIn()).get('group_error')).toBe(code);
        expect(store.upsertOrgGroup).not.toHaveBeenCalled();
        expect(deleted).toEqual([`oauth:${GROUP}`]);
    });

    it('revokes a refused session at its host too', async () => {
        restore.mockResolvedValue(session(undefined, 'https://bsky.social'));
        await signIn();
        expect(signOut).toHaveBeenCalledTimes(1);
    });

    it("leaves the other org's session alone when the group is already linked", async () => {
        vi.mocked(store.getOrgGroupByDid).mockResolvedValue({ orgId: 'org-2' } as Awaited<ReturnType<typeof store.getOrgGroupByDid>>);

        expect((await signIn()).get('group_error')).toBe('group_already_linked');
        expect(deleted).toEqual([]);
    });

    it('re-authorizes a linked group while linking is off', async () => {
        vi.stubEnv('ATPROTO_GROUP_LINKING', '');
        expect((await signIn({ mode: 'reauthorize', expectedGroupDid: GROUP })).get('group')).toBe('connected');
    });

    it('marks the link broken when its re-authorization is refused', async () => {
        restore.mockResolvedValue(session('atproto'));

        await signIn({ mode: 'reauthorize', expectedGroupDid: GROUP });

        expect(store.updateOrgGroupSessionStatus).toHaveBeenCalledWith('org-1', 'needs_reauth', expect.anything());
    });
});

describe('verifyOrgGroupSession', () => {
    const connection = { orgId: 'org-1', groupDid: GROUP, sessionStatus: 'active' } as OrgGroup;
    const verify = () => verifyOrgGroupSession('org-1', { store: authStore });

    beforeEach(() => {
        vi.mocked(store.getOrgGroup).mockResolvedValue(connection);
        vi.mocked(store.updateOrgGroupSessionStatus).mockResolvedValue(connection);
        stored.set(`oauth:${GROUP}`, 'sealed');
    });

    it.each([
        ['restoring it fails', () => restore.mockResolvedValue(null)],
        [
            'reading its token fails',
            () => restore.mockResolvedValue({ getTokenInfo: async () => Promise.reject(new Error('fetch failed')) }),
        ],
    ])('changes nothing when the host cannot be reached (%s)', async (_name, arrange) => {
        arrange();
        expect(await verify()).toEqual({ status: 'unreachable' });
        expect(store.updateOrgGroupSessionStatus).not.toHaveBeenCalled();
    });

    it('marks it revoked when the host refused it, which deletes the session', async () => {
        restore.mockResolvedValue(null);
        stored.clear();

        expect(await verify()).toMatchObject({ status: 'checked' });
        expect(store.updateOrgGroupSessionStatus).toHaveBeenCalledWith('org-1', 'revoked', expect.anything());
    });

    it('marks a working session active', async () => {
        expect(await verify()).toMatchObject({ status: 'checked' });
        expect(store.updateOrgGroupSessionStatus).toHaveBeenCalledWith('org-1', 'active', expect.anything());
    });
});

describe('disconnectOrgGroup', () => {
    it('forgets the stored session even when the host cannot be reached', async () => {
        vi.mocked(store.getOrgGroup).mockResolvedValue({ groupDid: GROUP } as OrgGroup);
        stored.set(`oauth:${GROUP}`, 'sealed');
        restore.mockResolvedValue(null);

        await disconnectOrgGroup('org-1', { store: authStore });

        expect(stored.size).toBe(0);
        expect(store.deleteOrgGroup).toHaveBeenCalledWith('org-1');
    });
});
