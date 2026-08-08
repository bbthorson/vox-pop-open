import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { User } from 'firebase/auth';
import { ApiError } from '@vox-pop/web-api/client';
import type { AuthService } from '@vox-pop/web-auth/services/auth-service';
import type { AuthState } from '@vox-pop/web-auth/ports/auth-port';
import { FirebaseAuthAdapter, type FirebaseAuthAdapterDeps } from './firebase-adapter';

const { postData } = vi.hoisted(() => ({ postData: vi.fn() }));

vi.mock('@vox-pop/web-api/client', async () => {
    const actual = await vi.importActual<typeof import('@vox-pop/web-api/client')>(
        '@vox-pop/web-api/client',
    );
    return { ...actual, api: { ...actual.api, postData } };
});

/**
 * Unit tests for the Step 2 `FirebaseAuthAdapter`
 * (`specs/drafts/auth-finalization-plan.md` § Phase A, Step 2).
 *
 * The adapter takes its Firebase surface via injection, so these tests
 * drive lightweight fakes instead of mocking `firebase/auth`. The fake
 * `AuthService` exposes an `emit()` handle to fire the auth-state
 * listener the adapter subscribes to in its constructor.
 */

beforeEach(() => {
    vi.clearAllMocks();
});

// --- Fakes -------------------------------------------------------------------

interface FakeAuthService extends AuthService {
    /** Fire the auth-state listener with the given user (or null = signed out). */
    emit(user: User | null): void;
    /** Fire the ID-token listener (token rotation / sign-in) with the given user. */
    emitIdToken(user: User | null): void;
}

function makeFakeUser(overrides: Partial<User> = {}): User {
    return {
        uid: 'user-1',
        phoneNumber: '+15555550100',
        getIdToken: vi.fn().mockResolvedValue('id-token-abc'),
        ...overrides,
    } as unknown as User;
}

function makeFakeAuthService(): FakeAuthService {
    let listener: ((user: User | null) => void) | null = null;
    let idTokenListener: ((user: User | null) => void) | null = null;
    const svc = {
        currentUser: null as User | null,
        onAuthStateChanged: vi.fn((cb: (user: User | null) => void) => {
            listener = cb;
            return () => {
                listener = null;
            };
        }),
        onIdTokenChanged: vi.fn((cb: (user: User | null) => void) => {
            idTokenListener = cb;
            return () => {
                idTokenListener = null;
            };
        }),
        signOut: vi.fn().mockResolvedValue(undefined),
        signInWithCustomToken: vi.fn(),
        emit(user: User | null) {
            svc.currentUser = user;
            listener?.(user);
        },
        emitIdToken(user: User | null) {
            svc.currentUser = user;
            idTokenListener?.(user);
        },
    };
    return svc as unknown as FakeAuthService;
}

interface Harness {
    adapter: FirebaseAuthAdapter;
    authService: FakeAuthService;
}

function makeHarness(overrides: Partial<FirebaseAuthAdapterDeps> = {}): Harness {
    const authService = makeFakeAuthService();
    const adapter = new FirebaseAuthAdapter({ authService, ...overrides });
    return { adapter, authService };
}

// --- Session cookie sync -----------------------------------------------------

describe('FirebaseAuthAdapter — session cookie sync', () => {
    function makeSessionSync() {
        return {
            refresh: vi.fn().mockResolvedValue(undefined),
            clear: vi.fn().mockResolvedValue(undefined),
        };
    }

    it('refreshes the session cookie on an ID-token change while signed in', () => {
        const sessionSync = makeSessionSync();
        const { authService } = makeHarness({ sessionSync });
        authService.emitIdToken(makeFakeUser());
        expect(sessionSync.refresh).toHaveBeenCalledTimes(1);
    });

    it('does not refresh on an ID-token change when signed out', () => {
        const sessionSync = makeSessionSync();
        const { authService } = makeHarness({ sessionSync });
        authService.emitIdToken(null);
        expect(sessionSync.refresh).not.toHaveBeenCalled();
    });

    it('clears the session cookie on signOut', async () => {
        const sessionSync = makeSessionSync();
        const { adapter } = makeHarness({ sessionSync });
        await adapter.signOut();
        expect(sessionSync.clear).toHaveBeenCalledTimes(1);
    });

    it('still signs out (ok) if clearing the session cookie throws', async () => {
        const sessionSync = {
            refresh: vi.fn().mockResolvedValue(undefined),
            clear: vi.fn().mockRejectedValue(new Error('network')),
        };
        const { adapter, authService } = makeHarness({ sessionSync });
        const result = await adapter.signOut();
        expect(result.ok).toBe(true);
        expect(authService.signOut).toHaveBeenCalledTimes(1);
    });

    it('omitting sessionSync is safe — no ID-token subscription, signOut still works', async () => {
        const { adapter, authService } = makeHarness();
        expect(authService.onIdTokenChanged).not.toHaveBeenCalled();
        const result = await adapter.signOut();
        expect(result.ok).toBe(true);
    });
});

// --- State machine -----------------------------------------------------------

describe('FirebaseAuthAdapter — state transitions', () => {
    it('starts in hydrating before the first auth-state callback', () => {
        const { adapter } = makeHarness();
        expect(adapter.getState()).toEqual({ status: 'hydrating' });
    });

    it('transitions hydrating → signed-in when a user appears', () => {
        const { adapter, authService } = makeHarness();
        authService.emit(makeFakeUser({ uid: 'u-7', phoneNumber: '+15555550111' } as Partial<User>));
        expect(adapter.getState()).toEqual({
            status: 'signed-in',
            user: { uid: 'u-7', phoneNumber: '+15555550111' },
        });
    });

    it('emits phoneNumber null for a user without a phone number', () => {
        const { adapter, authService } = makeHarness();
        authService.emit(makeFakeUser({ phoneNumber: null } as Partial<User>));
        const state = adapter.getState();
        expect(state).toEqual({
            status: 'signed-in',
            user: { uid: 'user-1', phoneNumber: null },
        });
    });

    it('transitions hydrating → signed-out when no user appears', () => {
        const { adapter, authService } = makeHarness();
        authService.emit(null);
        expect(adapter.getState()).toEqual({ status: 'signed-out' });
    });

    it('transitions signed-in → signed-out on sign-out callback', () => {
        const { adapter, authService } = makeHarness();
        authService.emit(makeFakeUser());
        expect(adapter.getState().status).toBe('signed-in');
        authService.emit(null);
        expect(adapter.getState()).toEqual({ status: 'signed-out' });
    });

    it('subscribe fires immediately with the current state, then on each transition', () => {
        const { adapter, authService } = makeHarness();
        const seen: AuthState[] = [];
        const unsubscribe = adapter.subscribe((s) => seen.push(s));
        // immediate fire
        expect(seen).toEqual([{ status: 'hydrating' }]);
        authService.emit(makeFakeUser({ uid: 'u-1', phoneNumber: null } as Partial<User>));
        authService.emit(null);
        expect(seen).toEqual([
            { status: 'hydrating' },
            { status: 'signed-in', user: { uid: 'u-1', phoneNumber: null } },
            { status: 'signed-out' },
        ]);
        unsubscribe();
        authService.emit(makeFakeUser());
        // no further pushes after unsubscribe
        expect(seen).toHaveLength(3);
    });
});

// --- whenReady ---------------------------------------------------------------

describe('FirebaseAuthAdapter — whenReady', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('resolves ok immediately when already settled', async () => {
        const { adapter, authService } = makeHarness();
        authService.emit(makeFakeUser());
        const result = await adapter.whenReady();
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.value.status).toBe('signed-in');
    });

    it('resolves ok once the adapter settles after subscription', async () => {
        const { adapter, authService } = makeHarness();
        const pending = adapter.whenReady(10000);
        authService.emit(null);
        const result = await pending;
        expect(result).toEqual({ ok: true, value: { status: 'signed-out' } });
    });

    it('resolves err({ code: hydrating }) on timeout', async () => {
        vi.useFakeTimers();
        const { adapter } = makeHarness();
        const pending = adapter.whenReady(5000);
        await vi.advanceTimersByTimeAsync(5000);
        const result = await pending;
        expect(result).toEqual({ ok: false, error: { code: 'hydrating' } });
    });

    it('does not resolve again on transitions after the initial settle', async () => {
        const { adapter, authService } = makeHarness();
        authService.emit(makeFakeUser());
        const first = await adapter.whenReady();
        expect(first.ok).toBe(true);
        // A later sign-out must not affect an already-resolved whenReady;
        // a fresh call still reports the (now-settled) current state.
        authService.emit(null);
        const second = await adapter.whenReady();
        expect(second.ok).toBe(true);
        if (second.ok) expect(second.value.status).toBe('signed-out');
    });
});

// --- getToken ----------------------------------------------------------------

describe('FirebaseAuthAdapter — getToken', () => {
    it('returns err(hydrating) before the adapter settles', async () => {
        const { adapter } = makeHarness();
        const result = await adapter.getToken();
        expect(result).toEqual({ ok: false, error: { code: 'hydrating' } });
    });

    it('returns err(not-signed-in) when signed out', async () => {
        const { adapter, authService } = makeHarness();
        authService.emit(null);
        const result = await adapter.getToken();
        expect(result).toEqual({ ok: false, error: { code: 'not-signed-in' } });
    });

    it('returns ok(token) for a signed-in user', async () => {
        const { adapter, authService } = makeHarness();
        const user = makeFakeUser();
        authService.emit(user);
        const result = await adapter.getToken();
        expect(result).toEqual({ ok: true, value: 'id-token-abc' });
        expect(user.getIdToken).toHaveBeenCalledWith(false);
    });

    it('passes forceRefresh through to getIdToken', async () => {
        const { adapter, authService } = makeHarness();
        const user = makeFakeUser();
        authService.emit(user);
        await adapter.getToken({ forceRefresh: true });
        expect(user.getIdToken).toHaveBeenCalledWith(true);
    });

    it('returns err(refresh-failed) with the cause when getIdToken throws', async () => {
        const { adapter, authService } = makeHarness();
        const user = makeFakeUser({
            getIdToken: vi.fn().mockRejectedValue(new Error('token revoked')),
        } as Partial<User>);
        authService.emit(user);
        const result = await adapter.getToken({ forceRefresh: true });
        expect(result).toEqual({
            ok: false,
            error: { code: 'refresh-failed', cause: 'token revoked' },
        });
    });

    it('returns err(session-lost) when the user vanishes mid-refresh', async () => {
        const { adapter, authService } = makeHarness();
        const user = makeFakeUser({
            getIdToken: vi.fn().mockImplementation(async () => {
                // Simulate a cross-tab sign-out racing the refresh.
                authService.currentUser = null;
                throw new Error('user-token-expired');
            }),
        } as Partial<User>);
        authService.emit(user);
        const result = await adapter.getToken({ forceRefresh: true });
        expect(result).toEqual({ ok: false, error: { code: 'session-lost' } });
    });
});


// --- sign-in: AT Protocol OAuth only -----------------------------------------

describe('FirebaseAuthAdapter — sign-in lifecycle', () => {
    /**
     * Phone is no longer a way IN to apps/web. The adapter used to carry a
     * whole `signInWithPhoneNumber` + reCAPTCHA flow; AT Protocol OAuth is now
     * the only sign-in method, and a number is something you ADD to an account
     * (see the link tests below).
     */
    it('refuses phone sign-in', async () => {
        const { adapter, authService } = makeHarness();

        const result = await adapter.signIn({ method: 'phone-otp', phoneNumber: '+15555550100' });

        expect(result.ok).toBe(false);
        expect(result.ok === false && result.error.code).toBe('internal-error');
        // Nothing was sent — no SMS, no Firebase call.
        expect(postData).not.toHaveBeenCalled();
        expect(authService.currentUser).toBeNull();
    });

    it('refuses confirmSignIn — there is no phone handle to confirm', async () => {
        const { adapter } = makeHarness();

        const result = await adapter.confirmSignIn({
            method: 'phone-otp',
            confirmationId: '+15555550100',
            code: '123456',
        });

        expect(result.ok).toBe(false);
    });

    it('did-oauth returns the PDS redirect URL from authorize-login', async () => {
        const fetchMock = vi.fn().mockResolvedValue(
            new Response(JSON.stringify({ success: true, data: { url: 'https://pds.example/authorize' } }), {
                status: 200,
            }),
        );
        vi.stubGlobal('fetch', fetchMock);

        const { adapter } = makeHarness();
        const result = await adapter.signIn({ method: 'did-oauth', handle: 'alice.bsky.social' });

        expect(result).toEqual({
            ok: true,
            value: { method: 'did-oauth', redirectUrl: 'https://pds.example/authorize' },
        });
        vi.unstubAllGlobals();
    });
});

// --- link phone to current account (BFF / Twilio Verify) ---------------------

describe('FirebaseAuthAdapter — linkPhone / confirmLinkPhone', () => {
    const SIGNED_IN = {
        uid: 'u1',
        phoneNumber: null,
        getIdToken: vi.fn().mockResolvedValue('id-token'),
    } as unknown as User;

    function signedInHarness() {
        const h = makeHarness();
        h.authService.emit(SIGNED_IN);
        return h;
    }

    it('linkPhone sends the code through the BFF, not Firebase', async () => {
        postData.mockResolvedValueOnce({ status: 'pending', phoneNumber: '+15555550100' });
        const { adapter } = signedInHarness();

        const result = await adapter.linkPhone({ phoneNumber: '+15555550100' });

        expect(postData).toHaveBeenCalledWith(
            '/auth/otp/send',
            { phoneNumber: '+15555550100' },
            { headers: { Authorization: 'Bearer id-token' } },
        );
        // The handle is just the number — Twilio Verify keys its check on it,
        // so there is no opaque verificationId to hold across the two steps.
        expect(result).toEqual({ ok: true, value: { confirmationId: '+15555550100' } });
    });

    it('linkPhone requires a session — it links, it does not sign in', async () => {
        const { adapter } = makeHarness();

        const result = await adapter.linkPhone({ phoneNumber: '+15555550100' });

        expect(result).toEqual({ ok: false, error: { code: 'not-signed-in' } });
        expect(postData).not.toHaveBeenCalled();
    });

    it('confirmLinkPhone binds via /auth/otp/link — never /verify', async () => {
        // `/verify` would sign the user in AS the number, replacing the
        // session they are trying to enrich.
        postData.mockResolvedValueOnce({ phoneNumber: '+15555550100' });
        const { adapter } = signedInHarness();

        const result = await adapter.confirmLinkPhone({
            confirmationId: '+15555550100',
            code: '123456',
        });

        expect(result).toEqual({ ok: true, value: undefined });
        expect(postData).toHaveBeenCalledWith(
            '/auth/otp/link',
            { phoneNumber: '+15555550100', code: '123456' },
            { headers: { Authorization: 'Bearer id-token' } },
        );
    });

    it('confirmLinkPhone emits the new phone number to subscribers', async () => {
        // The link happens server-side, so no Firebase listener fires and the
        // client `User` still reports the old number. Without this transition
        // `useAuthState` shows "no phone" until a reload.
        postData.mockResolvedValueOnce({ phoneNumber: '+15555550100' });
        const { adapter } = signedInHarness();

        const states: AuthState[] = [];
        adapter.subscribe((s) => states.push(s));

        await adapter.confirmLinkPhone({ confirmationId: '+15555550100', code: '123456' });

        expect(states.at(-1)).toEqual({
            status: 'signed-in',
            user: { uid: 'u1', phoneNumber: '+15555550100' },
        });
    });

    it('maps a 409 to credential-in-use — the number is on another account', async () => {
        // The one link failure a user cannot fix by retrying, so it must not
        // render as "check the number you typed".
        postData.mockRejectedValueOnce(new ApiError(409, 'already linked'));
        const { adapter } = signedInHarness();

        const result = await adapter.confirmLinkPhone({
            confirmationId: '+15555550100',
            code: '123456',
        });

        expect(result).toEqual({ ok: false, error: { code: 'credential-in-use' } });
    });

    it('maps a 400 on confirm to a bad code, and a 429 to rate-limited', async () => {
        const { adapter } = signedInHarness();

        postData.mockRejectedValueOnce(new ApiError(400, 'bad code'));
        expect(
            await adapter.confirmLinkPhone({ confirmationId: '+15555550100', code: '000000' }),
        ).toEqual({ ok: false, error: { code: 'invalid-credential', which: 'code' } });

        postData.mockRejectedValueOnce(new ApiError(429, 'slow down'));
        expect(await adapter.linkPhone({ phoneNumber: '+15555550100' })).toEqual({
            ok: false,
            error: { code: 'rate-limited' },
        });
    });
});
