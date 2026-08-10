import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * The session store is the app's whole identity layer since identity phase 4,
 * so what is pinned here is the set of states that must never exist: a token
 * without a user, a user whose `uid` is `undefined`, and a signed-out app that
 * still sends a bearer.
 *
 * AsyncStorage is mocked with an in-memory map rather than stubbed per-test.
 * That is the point of the migration as much as any of it: the store's only
 * native dependency is a key-value API with four methods, so the module — and
 * everything downstream of it, including `apiClient` — is reachable from this
 * suite. `@react-native-firebase/auth` was not.
 */

const store = new Map<string, string>();

vi.mock('@react-native-async-storage/async-storage', () => ({
    default: {
        getItem: async (k: string) => store.get(k) ?? null,
        setItem: async (k: string, v: string) => {
            store.set(k, v);
        },
        multiSet: async (pairs: [string, string][]) => {
            for (const [k, v] of pairs) store.set(k, v);
        },
        multiRemove: async (keys: string[]) => {
            for (const k of keys) store.delete(k);
        },
    },
}));

const {
    clearSession,
    getSessionToken,
    loadSession,
    peekSession,
    resetSessionCacheForTests,
    saveSession,
    subscribeToSession,
    updateSessionUser,
} = await import('./session-store');

const TOKEN_KEY = 'voxpop_session_token';
const USER_KEY = 'voxpop_session_user';

beforeEach(() => {
    store.clear();
    resetSessionCacheForTests();
});

describe('session-store', () => {
    it('round-trips a session across a cold start', async () => {
        await saveSession({ token: 'vps_abc', user: { uid: 'u1' } });

        // Simulate a fresh process: the cache is gone, the disk is not.
        resetSessionCacheForTests();

        expect(await loadSession()).toEqual({ token: 'vps_abc', user: { uid: 'u1' } });
        expect(await getSessionToken()).toBe('vps_abc');
    });

    it('returns the token on a cold start without an explicit load', async () => {
        // `apiClient` calls `getSessionToken()` directly, and the first request
        // after launch can beat AuthProvider's effect. If that read did not
        // fall back to disk, the app's first call would go out anonymous and
        // 401 — clearing a session that was perfectly valid.
        await saveSession({ token: 'vps_abc', user: { uid: 'u1' } });
        resetSessionCacheForTests();

        expect(await getSessionToken()).toBe('vps_abc');
    });

    it('signs out rather than trusting a malformed persisted user', async () => {
        // localStorage's mobile equivalent is still user-writable on a rooted
        // device, and an older build's shape is the realistic case. A user whose
        // `uid` is undefined would otherwise travel as an identity through every
        // query key and the onboarding flag table.
        store.set(TOKEN_KEY, 'vps_abc');
        store.set(USER_KEY, JSON.stringify({ phoneNumber: '+15555555555' }));

        expect(await loadSession()).toBeNull();
        expect(await getSessionToken()).toBeNull();
        expect(store.has(TOKEN_KEY)).toBe(false);
    });

    it('signs out rather than trusting unparseable JSON', async () => {
        store.set(TOKEN_KEY, 'vps_abc');
        store.set(USER_KEY, '{not json');

        expect(await loadSession()).toBeNull();
    });

    it('treats a half-written pair as no session, and clears it', async () => {
        // Half a session authenticates requests while the UI believes nobody is
        // signed in — the failure mode nothing announces.
        store.set(TOKEN_KEY, 'vps_abc');

        expect(await loadSession()).toBeNull();
        expect(store.has(TOKEN_KEY)).toBe(false);
    });

    it('notifies subscribers on save, update and clear', async () => {
        const seen: (string | null)[] = [];
        subscribeToSession((s) => seen.push(s?.user.uid ?? null));

        await saveSession({ token: 'vps_abc', user: { uid: 'u1' } });
        await updateSessionUser({ phoneNumber: '+15555555555' });
        await clearSession();

        expect(seen).toEqual(['u1', 'u1', null]);
    });

    it('persists a linked phone number without disturbing the token', async () => {
        // The link response is the only place the client ever learns the number:
        // `GET /users/me` answers with the PII-stripped `ProfileView`.
        await saveSession({ token: 'vps_abc', user: { uid: 'u1' } });

        await updateSessionUser({ phoneNumber: '+15555555555' });
        resetSessionCacheForTests();

        expect(await loadSession()).toEqual({
            token: 'vps_abc',
            user: { uid: 'u1', phoneNumber: '+15555555555' },
        });
    });

    it('ignores a user update when signed out', async () => {
        await updateSessionUser({ phoneNumber: '+15555555555' });

        expect(peekSession()).toBeNull();
        expect(store.has(USER_KEY)).toBe(false);
    });

    it('leaves nothing on disk after a clear', async () => {
        await saveSession({ token: 'vps_abc', user: { uid: 'u1' } });

        await clearSession();

        expect(store.size).toBe(0);
        expect(await getSessionToken()).toBeNull();
    });
});
