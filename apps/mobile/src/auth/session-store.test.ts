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
        removeItem: async (k: string) => {
            store.delete(k);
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
    peekRefreshToken,
    peekSession,
    renewSession,
    resetSessionCacheForTests,
    saveSession,
    setAccountChangeHandler,
    subscribeToSession,
    updateSessionUser,
} = await import('./session-store');

const SESSION_KEY = 'voxpop_session_v2';

/** An ISO expiry `minutes` from now. Negative is already expired. */
function expiry(minutes: number): string {
    return new Date(Date.now() + minutes * 60_000).toISOString();
}

/** A full session, live for 15 minutes unless told otherwise. */
function session(overrides: Partial<Record<string, unknown>> = {}) {
    return {
        accessToken: 'jwt-access',
        accessExpiresAt: expiry(15),
        refreshToken: 'vpr_refresh',
        user: { uid: 'u1' },
        ...overrides,
    } as Parameters<typeof saveSession>[0];
}

const fetchMock = vi.fn();

/** A successful `/auth/session/refresh` response. */
function refreshOk(accessToken = 'jwt-renewed') {
    return {
        ok: true,
        status: 200,
        json: async () => ({
            data: {
                accessToken,
                accessExpiresAt: expiry(15),
                refreshToken: 'vpr_rotated',
            },
        }),
    };
}

beforeEach(() => {
    store.clear();
    resetSessionCacheForTests();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
});

describe('session-store', () => {
    it('round-trips a session across a cold start', async () => {
        const saved = session();
        await saveSession(saved);

        // Simulate a fresh process: the cache is gone, the disk is not.
        resetSessionCacheForTests();

        expect(await loadSession()).toEqual(saved);
        expect(await getSessionToken()).toBe('jwt-access');
    });

    it('returns the token on a cold start without an explicit load', async () => {
        // `apiClient` calls `getSessionToken()` directly, and the first request
        // after launch can beat AuthProvider's effect. If that read did not
        // fall back to disk, the app's first call would go out anonymous and
        // 401 — clearing a session that was perfectly valid.
        await saveSession(session());
        resetSessionCacheForTests();

        expect(await getSessionToken()).toBe('jwt-access');
    });

    it('signs out rather than trusting a malformed persisted user', async () => {
        // localStorage's mobile equivalent is still user-writable on a rooted
        // device, and an older build's shape is the realistic case. A user whose
        // `uid` is undefined would otherwise travel as an identity through every
        // query key and the onboarding flag table.
        store.set(SESSION_KEY, JSON.stringify(session({ user: { phoneNumber: '+15555555555' } })));

        expect(await loadSession()).toBeNull();
        expect(await getSessionToken()).toBeNull();
        expect(store.has(SESSION_KEY)).toBe(false);
    });

    it('signs out rather than trusting unparseable JSON', async () => {
        store.set(SESSION_KEY, '{not json');

        expect(await loadSession()).toBeNull();
    });

    it('treats a session with no refresh token as no session, and clears it', async () => {
        // The state one envelope exists to make impossible. An access token
        // with no way to renew it dies in fifteen minutes and looks like a bug
        // in whatever screen happens to be open.
        const { refreshToken: _dropped, ...half } = session();
        store.set(SESSION_KEY, JSON.stringify(half));

        expect(await loadSession()).toBeNull();
        expect(store.has(SESSION_KEY)).toBe(false);
    });

    it('sweeps the pre-collapse `vps_` keys on load', async () => {
        // No migration: a v1 blob held a different credential, so the only
        // correct reading of one is "sign in again".
        store.set('voxpop_session_token', 'vps_abc');
        store.set('voxpop_session_user', JSON.stringify({ uid: 'u1' }));

        expect(await loadSession()).toBeNull();
        expect(store.has('voxpop_session_token')).toBe(false);
        expect(store.has('voxpop_session_user')).toBe(false);
    });

    it('notifies subscribers on save, update and clear', async () => {
        const seen: (string | null)[] = [];
        subscribeToSession((s) => seen.push(s?.user.uid ?? null));

        await saveSession(session());
        await updateSessionUser({ phoneNumber: '+15555555555' });
        await clearSession();

        expect(seen).toEqual(['u1', 'u1', null]);
    });

    it('persists a linked phone number without disturbing the token', async () => {
        // The link response is the only place the client ever learns the number:
        // `GET /users/me` answers with the PII-stripped `ProfileView`.
        const saved = session();
        await saveSession(saved);

        await updateSessionUser({ phoneNumber: '+15555555555' });
        resetSessionCacheForTests();

        expect(await loadSession()).toEqual({
            ...saved,
            user: { uid: 'u1', phoneNumber: '+15555555555' },
        });
    });

    it('ignores a user update when signed out', async () => {
        await updateSessionUser({ phoneNumber: '+15555555555' });

        expect(peekSession()).toBeNull();
        expect(store.has(SESSION_KEY)).toBe(false);
    });

    it('leaves nothing on disk after a clear', async () => {
        await saveSession(session());

        await clearSession();

        expect(store.size).toBe(0);
        expect(await getSessionToken()).toBeNull();
    });
});

describe('session-store renewal', () => {
    it('hands back a live token without calling the network', async () => {
        await saveSession(session());

        expect(await getSessionToken()).toBe('jwt-access');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('renews before expiry rather than after a request has failed', async () => {
        // Reactive renewal on a phone is markedly worse: the request that
        // discovers the expiry may be an outbox flush carrying a recording the
        // user believes is already sent.
        await saveSession(session({ accessExpiresAt: expiry(1) }));
        fetchMock.mockResolvedValueOnce(refreshOk());

        expect(await getSessionToken()).toBe('jwt-renewed');
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(String(fetchMock.mock.calls[0][0])).toContain('/api/v1/auth/session/refresh');
    });

    it('sends the refresh token in the body, never as a bearer', async () => {
        // It is not an API credential, and the one endpoint that accepts it is
        // the refresh route.
        await saveSession(session({ accessExpiresAt: expiry(-1) }));
        fetchMock.mockResolvedValueOnce(refreshOk());

        await getSessionToken();

        const init = fetchMock.mock.calls[0][1];
        expect(JSON.parse(init.body)).toEqual({ refreshToken: 'vpr_refresh' });
        expect(JSON.stringify(init.headers ?? {})).not.toContain('Authorization');
    });

    it('stores the rotated refresh token, not the spent one', async () => {
        // Rotation means the presented token is dead the moment it is redeemed.
        // Keeping it would make the NEXT renewal a replay — which reuse
        // detection reads as theft and answers by killing the family.
        await saveSession(session({ accessExpiresAt: expiry(-1) }));
        fetchMock.mockResolvedValueOnce(refreshOk());

        await getSessionToken();

        expect(peekRefreshToken()).toBe('vpr_rotated');
    });

    it('single-flights concurrent renewals into one request', async () => {
        // THE reason `renewSession` exists. On resume an outbox flush, a pull, a
        // refetch and a push sync all ask for a bearer at once; if each spent
        // the refresh token the BFF would see concurrent redemptions and revoke
        // the family — a silent forced logout at the busiest moment.
        await saveSession(session({ accessExpiresAt: expiry(-1) }));

        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        fetchMock.mockImplementationOnce(async () => {
            await gate;
            return refreshOk();
        });

        const all = Promise.all([getSessionToken(), getSessionToken(), getSessionToken()]);
        release();
        const tokens = await all;

        expect(fetchMock).toHaveBeenCalledOnce();
        expect(tokens).toEqual(['jwt-renewed', 'jwt-renewed', 'jwt-renewed']);
    });

    it('allows a later renewal after an earlier one failed', async () => {
        // The in-flight slot is cleared in a `finally`; a rejected promise left
        // parked there would wedge every subsequent call.
        await saveSession(session({ accessExpiresAt: expiry(-1) }));

        fetchMock.mockRejectedValueOnce(new Error('offline'));
        await getSessionToken();

        fetchMock.mockResolvedValueOnce(refreshOk());
        expect(await getSessionToken()).toBe('jwt-renewed');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('keeps the session when renewal fails on the network', async () => {
        // Offline is the common case on a handset and must not cost the user
        // their session. The stale token is still the best thing available.
        await saveSession(session({ accessExpiresAt: expiry(-1) }));
        fetchMock.mockRejectedValueOnce(new Error('offline'));

        expect(await getSessionToken()).toBe('jwt-access');
        expect(peekSession()).not.toBeNull();
    });

    it('signs out when the refresh family is dead', async () => {
        // 401 means expired, unknown, or burned for reuse — no retry revives it.
        await saveSession(session({ accessExpiresAt: expiry(-1) }));
        fetchMock.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) });

        expect(await getSessionToken()).toBeNull();
        expect(peekSession()).toBeNull();
        expect(store.size).toBe(0);
    });

    it('does not resurrect a session that was signed out mid-renewal', async () => {
        // `renewSession` re-reads the cache before writing. Closing over the
        // pre-flight session would restore one the user just ended.
        await saveSession(session({ accessExpiresAt: expiry(-1) }));

        fetchMock.mockImplementationOnce(async () => {
            await clearSession();
            return refreshOk();
        });

        expect(await renewSession()).toBe(false);
        expect(peekSession()).toBeNull();
    });

    it('treats an unparseable expiry as expired rather than never renewing', async () => {
        // NaN compares false against everything, so an unchecked bad expiry
        // would read as "not due" and the session would never renew again.
        await saveSession(session({ accessExpiresAt: 'not-a-date' }));
        fetchMock.mockResolvedValueOnce(refreshOk());

        expect(await getSessionToken()).toBe('jwt-renewed');
    });

    describe('account change handler', () => {
        // The handler is what empties the local database when a different
        // account signs in (db/account-scope.ts). It has to run before the new
        // session is visible: a subscriber or the sync loop that saw the new
        // token first could render or flush the previous account's data.
        it('runs with the new uid before subscribers see the session', async () => {
            const order: string[] = [];
            setAccountChangeHandler((uid) => order.push(`handler:${uid}:${peekSession()?.user.uid ?? 'none'}`));
            subscribeToSession((s) => order.push(`subscriber:${s?.user.uid}`));

            await saveSession(session({ user: { uid: 'u2' } }));

            expect(order).toEqual(['handler:u2:none', 'subscriber:u2']);
        });

        it('runs for the session restored on a cold start', async () => {
            await saveSession(session());
            resetSessionCacheForTests();
            const seen: string[] = [];
            setAccountChangeHandler((uid) => seen.push(uid));

            await loadSession();

            expect(seen).toEqual(['u1']);
        });

        it('fails the sign-in rather than exposing the session when it throws', async () => {
            setAccountChangeHandler(() => {
                throw new Error('could not empty the local database');
            });

            await expect(saveSession(session())).rejects.toThrow('could not empty');
            expect(peekSession()).toBeNull();
            expect(store.has(SESSION_KEY)).toBe(false);
        });
    });
});
