import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ConfirmationResult, User } from 'firebase/auth';
import type { AuthService } from '@vox-pop/web-auth/services/auth-service';
import type { AuthState, RecaptchaVerifierLike } from '@vox-pop/web-auth/ports/auth-port';
import { FirebaseAuthAdapter, type FirebaseAuthAdapterDeps } from './firebase-adapter';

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
        signInWithPhoneNumber: vi.fn(),
        linkWithPhoneNumber: vi.fn(),
        signOut: vi.fn().mockResolvedValue(undefined),
        linkWithCredential: vi.fn(),
        signInWithCustomToken: vi.fn(),
        createPhoneCredential: vi.fn(),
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

function makeFakeVerifier(): RecaptchaVerifierLike {
    return {
        verify: vi.fn().mockResolvedValue('recaptcha-token'),
        clear: vi.fn(),
    };
}

interface Harness {
    adapter: FirebaseAuthAdapter;
    authService: FakeAuthService;
    createRecaptchaVerifier: ReturnType<typeof vi.fn>;
}

function makeHarness(overrides: Partial<FirebaseAuthAdapterDeps> = {}): Harness {
    const authService = makeFakeAuthService();
    const createRecaptchaVerifier = vi.fn(async () => makeFakeVerifier());
    const adapter = new FirebaseAuthAdapter({
        authService,
        createRecaptchaVerifier: createRecaptchaVerifier as unknown as () => Promise<RecaptchaVerifierLike>,
        ...overrides,
    });
    return { adapter, authService, createRecaptchaVerifier };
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

// --- getRecaptchaVerifier ----------------------------------------------------

describe('FirebaseAuthAdapter — getRecaptchaVerifier', () => {
    it('returns ok with a verifier and is idempotent across calls', async () => {
        const { adapter, createRecaptchaVerifier } = makeHarness();
        const first = await adapter.getRecaptchaVerifier();
        const second = await adapter.getRecaptchaVerifier();
        expect(first.ok).toBe(true);
        expect(second.ok).toBe(true);
        if (first.ok && second.ok) {
            // Same cached instance, factory invoked exactly once.
            expect(second.value).toBe(first.value);
        }
        expect(createRecaptchaVerifier).toHaveBeenCalledTimes(1);
    });

    it('forwards the underlying verifier properties (Firebase `type`, other methods) through the wrapper', async () => {
        // The returned verifier is handed to signInWithPhoneNumber, which
        // requires a full ApplicationVerifier — most critically
        // `type === 'recaptcha'`. The wrapper must forward it (and any other
        // SDK field), not drop it to a bare { verify, clear } object.
        const underlying = {
            type: 'recaptcha',
            verify: vi.fn().mockResolvedValue('tok'),
            clear: vi.fn(),
            render: vi.fn().mockResolvedValue(undefined),
        };
        const createRecaptchaVerifier = vi.fn(async () => underlying);
        const { adapter } = makeHarness({
            createRecaptchaVerifier: createRecaptchaVerifier as unknown as () => Promise<RecaptchaVerifierLike>,
        });
        const result = await adapter.getRecaptchaVerifier();
        expect(result.ok).toBe(true);
        if (result.ok) {
            const v = result.value as RecaptchaVerifierLike & { type?: string; render?: () => unknown };
            expect(v.type).toBe('recaptcha'); // forwarded — the Step 7 fix
            expect(typeof v.render).toBe('function'); // arbitrary methods forwarded too
            await expect(v.verify()).resolves.toBe('tok');
            expect(underlying.verify).toHaveBeenCalledTimes(1);
        }
    });

    it('de-dupes concurrent calls into one factory invocation', async () => {
        const { adapter, createRecaptchaVerifier } = makeHarness();
        const [a, b] = await Promise.all([
            adapter.getRecaptchaVerifier(),
            adapter.getRecaptchaVerifier(),
        ]);
        expect(a.ok && b.ok).toBe(true);
        expect(createRecaptchaVerifier).toHaveBeenCalledTimes(1);
    });

    it('returns err(verification-misconfigured) when the factory rejects', async () => {
        const createRecaptchaVerifier = vi.fn().mockRejectedValue(
            new Error('Invalid domain for site key'),
        );
        const { adapter } = makeHarness({
            createRecaptchaVerifier: createRecaptchaVerifier as unknown as () => Promise<RecaptchaVerifierLike>,
        });
        const result = await adapter.getRecaptchaVerifier();
        expect(result).toEqual({
            ok: false,
            error: { code: 'verification-misconfigured', cause: 'Invalid domain for site key' },
        });
    });

    it('retries the factory on a later call after a failure', async () => {
        const createRecaptchaVerifier = vi
            .fn()
            .mockRejectedValueOnce(new Error('transient'))
            .mockResolvedValueOnce(makeFakeVerifier());
        const { adapter } = makeHarness({
            createRecaptchaVerifier: createRecaptchaVerifier as unknown as () => Promise<RecaptchaVerifierLike>,
        });
        const first = await adapter.getRecaptchaVerifier();
        expect(first.ok).toBe(false);
        const second = await adapter.getRecaptchaVerifier();
        expect(second.ok).toBe(true);
        expect(createRecaptchaVerifier).toHaveBeenCalledTimes(2);
    });

    it('renders a fresh verifier after the previous one was cleared', async () => {
        // The port contract promises a freshly-rendered verifier once a
        // prior one is cleared — the cache must not hand back the dead one.
        const verifiers = [makeFakeVerifier(), makeFakeVerifier()];
        const createRecaptchaVerifier = vi
            .fn()
            .mockResolvedValueOnce(verifiers[0])
            .mockResolvedValueOnce(verifiers[1]);
        const { adapter } = makeHarness({
            createRecaptchaVerifier: createRecaptchaVerifier as unknown as () => Promise<RecaptchaVerifierLike>,
        });
        const first = await adapter.getRecaptchaVerifier();
        expect(first.ok).toBe(true);
        if (first.ok) {
            first.value.clear();
            // The wrapper delegates clear() to the underlying verifier.
            expect(verifiers[0].clear).toHaveBeenCalledTimes(1);
        }
        const second = await adapter.getRecaptchaVerifier();
        expect(second.ok).toBe(true);
        expect(createRecaptchaVerifier).toHaveBeenCalledTimes(2);
        // The replacement is a distinct instance from the cleared one.
        if (first.ok && second.ok) expect(second.value).not.toBe(first.value);
    });

    it('a stale wrapper clear() does not evict a newer cached verifier', async () => {
        const { adapter } = makeHarness();
        const first = await adapter.getRecaptchaVerifier();
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        first.value.clear(); // evicts v1
        const second = await adapter.getRecaptchaVerifier(); // creates v2, now cached
        expect(second.ok).toBe(true);
        // A late clear() on the stale v1 wrapper must NOT null out v2.
        first.value.clear();
        const third = await adapter.getRecaptchaVerifier();
        expect(third.ok && second.ok && third.value === second.value).toBe(true);
    });
});

// --- signIn / confirmSignIn / signOut ----------------------------------------

describe('FirebaseAuthAdapter — sign-in lifecycle', () => {
    function fakeConfirmation(verificationId: string, confirm = vi.fn().mockResolvedValue({})): ConfirmationResult {
        return { verificationId, confirm } as unknown as ConfirmationResult;
    }

    it('signIn (happy path) returns a confirmation handle', async () => {
        const { adapter, authService } = makeHarness();
        vi.mocked(authService.signInWithPhoneNumber).mockResolvedValue(
            fakeConfirmation('vid-123'),
        );
        const verifier = makeFakeVerifier();
        const result = await adapter.signIn({
            method: 'firebase-phone',
            phoneNumber: '+15555550100',
            verifier,
        });
        expect(result).toEqual({
            ok: true,
            value: { method: 'firebase-phone', confirmationId: 'vid-123' },
        });
        expect(authService.signInWithPhoneNumber).toHaveBeenCalledWith('+15555550100', verifier);
    });

    it('signIn reads the reCAPTCHA-Enterprise-readiness probe on both resolve and reject', async () => {
        const getRecaptchaEnterpriseReady = vi.fn(() => false as boolean | null);
        const { adapter, authService } = makeHarness({ getRecaptchaEnterpriseReady });

        // Resolve path — probe read for the success diagnostic.
        vi.mocked(authService.signInWithPhoneNumber).mockResolvedValueOnce(
            fakeConfirmation('vid-ok'),
        );
        await adapter.signIn({
            method: 'firebase-phone',
            phoneNumber: '+15555550100',
            verifier: makeFakeVerifier(),
        });
        expect(getRecaptchaEnterpriseReady).toHaveBeenCalled();

        // Reject path — probe read again for the failure diagnostic.
        getRecaptchaEnterpriseReady.mockClear();
        vi.mocked(authService.signInWithPhoneNumber).mockRejectedValueOnce(
            Object.assign(new Error('captcha'), { code: 'auth/captcha-check-failed' }),
        );
        await adapter.signIn({
            method: 'firebase-phone',
            phoneNumber: '+15555550100',
            verifier: makeFakeVerifier(),
        });
        expect(getRecaptchaEnterpriseReady).toHaveBeenCalled();
    });

    it('signIn maps an invalid phone number to invalid-credential(phone)', async () => {
        const { adapter, authService } = makeHarness();
        vi.mocked(authService.signInWithPhoneNumber).mockRejectedValue(
            Object.assign(new Error('bad number'), { code: 'auth/invalid-phone-number' }),
        );
        const result = await adapter.signIn({
            method: 'firebase-phone',
            phoneNumber: 'nope',
            verifier: makeFakeVerifier(),
        });
        expect(result).toEqual({
            ok: false,
            error: { code: 'invalid-credential', which: 'phone' },
        });
    });

    it('signIn maps too-many-requests to rate-limited', async () => {
        const { adapter, authService } = makeHarness();
        vi.mocked(authService.signInWithPhoneNumber).mockRejectedValue(
            Object.assign(new Error('slow down'), { code: 'auth/too-many-requests' }),
        );
        const result = await adapter.signIn({
            method: 'firebase-phone',
            phoneNumber: '+15555550100',
            verifier: makeFakeVerifier(),
        });
        expect(result).toEqual({ ok: false, error: { code: 'rate-limited' } });
    });

    it('signIn maps a captcha failure to verification-misconfigured', async () => {
        const { adapter, authService } = makeHarness();
        vi.mocked(authService.signInWithPhoneNumber).mockRejectedValue(
            Object.assign(new Error('captcha'), { code: 'auth/captcha-check-failed' }),
        );
        const result = await adapter.signIn({
            method: 'firebase-phone',
            phoneNumber: '+15555550100',
            verifier: makeFakeVerifier(),
        });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('verification-misconfigured');
    });

    it('signIn maps a codeless error (network failure) to internal-error, not a bad credential', async () => {
        const { adapter, authService } = makeHarness();
        // No `auth/*` code — e.g. a fetch/network failure. Reporting this as
        // an invalid phone number would be misleading.
        vi.mocked(authService.signInWithPhoneNumber).mockRejectedValue(
            new Error('Failed to fetch'),
        );
        const result = await adapter.signIn({
            method: 'firebase-phone',
            phoneNumber: '+15555550100',
            verifier: makeFakeVerifier(),
        });
        expect(result).toEqual({
            ok: false,
            error: { code: 'internal-error', cause: 'Failed to fetch' },
        });
    });

    it('confirmSignIn (happy path) confirms the OTP and clears the pending handle', async () => {
        const { adapter, authService } = makeHarness();
        const confirm = vi.fn().mockResolvedValue({});
        vi.mocked(authService.signInWithPhoneNumber).mockResolvedValue(
            fakeConfirmation('vid-xyz', confirm),
        );
        const signInResult = await adapter.signIn({
            method: 'firebase-phone',
            phoneNumber: '+15555550100',
            verifier: makeFakeVerifier(),
        });
        expect(signInResult.ok).toBe(true);

        const result = await adapter.confirmSignIn({
            method: 'firebase-phone',
            confirmationId: 'vid-xyz',
            code: '123456',
        });
        expect(result).toEqual({ ok: true, value: undefined });
        expect(confirm).toHaveBeenCalledWith('123456');

        // The handle is consumed — a replay can't be confirmed again.
        const replay = await adapter.confirmSignIn({
            method: 'firebase-phone',
            confirmationId: 'vid-xyz',
            code: '123456',
        });
        expect(replay).toEqual({ ok: false, error: { code: 'invalid-credential', which: 'token' } });
    });

    it('confirmSignIn returns invalid-credential(token) for an unknown handle', async () => {
        const { adapter } = makeHarness();
        const result = await adapter.confirmSignIn({
            method: 'firebase-phone',
            confirmationId: 'never-issued',
            code: '000000',
        });
        expect(result).toEqual({ ok: false, error: { code: 'invalid-credential', which: 'token' } });
    });

    it('confirmSignIn maps a wrong OTP to invalid-credential(code)', async () => {
        const { adapter, authService } = makeHarness();
        const confirm = vi.fn().mockRejectedValue(
            Object.assign(new Error('wrong code'), { code: 'auth/invalid-verification-code' }),
        );
        vi.mocked(authService.signInWithPhoneNumber).mockResolvedValue(
            fakeConfirmation('vid-otp', confirm),
        );
        await adapter.signIn({
            method: 'firebase-phone',
            phoneNumber: '+15555550100',
            verifier: makeFakeVerifier(),
        });
        const result = await adapter.confirmSignIn({
            method: 'firebase-phone',
            confirmationId: 'vid-otp',
            code: '999999',
        });
        expect(result).toEqual({ ok: false, error: { code: 'invalid-credential', which: 'code' } });
    });

    it('signOut returns ok and delegates to the auth service', async () => {
        const { adapter, authService } = makeHarness();
        const result = await adapter.signOut();
        expect(result).toEqual({ ok: true, value: undefined });
        expect(authService.signOut).toHaveBeenCalled();
    });

    it('signOut maps a thrown error to internal-error', async () => {
        const { adapter, authService } = makeHarness();
        vi.mocked(authService.signOut).mockRejectedValue(new Error('network down'));
        const result = await adapter.signOut();
        expect(result).toEqual({
            ok: false,
            error: { code: 'internal-error', cause: 'network down' },
        });
    });
});

// --- link phone to current account -------------------------------------------

describe('FirebaseAuthAdapter — linkPhone / confirmLinkPhone', () => {
    /**
     * A fake `ConfirmationResult` whose `confirm()` resolves with a
     * `UserCredential`-shaped `{ user }` — matching the real
     * `linkWithPhoneNumber` flow, where `.confirm()` LINKS the phone and
     * returns the (same) user with its now-populated `phoneNumber`.
     */
    function fakeConfirmation(verificationId: string, linkedUser?: User): ConfirmationResult {
        return {
            verificationId,
            confirm: vi.fn().mockResolvedValue({ user: linkedUser ?? makeFakeUser() }),
        } as unknown as ConfirmationResult;
    }

    it('linkPhone returns not-signed-in when there is no current user', async () => {
        const { adapter } = makeHarness();
        const result = await adapter.linkPhone({ phoneNumber: '+15555550100', verifier: makeFakeVerifier() });
        expect(result).toEqual({ ok: false, error: { code: 'not-signed-in' } });
    });

    it('linkPhone sends the OTP (without signing in) and returns the confirmationId', async () => {
        const { adapter, authService } = makeHarness();
        authService.emit(makeFakeUser()); // a current user exists
        vi.mocked(authService.linkWithPhoneNumber).mockResolvedValue(fakeConfirmation('vid-link'));
        const result = await adapter.linkPhone({ phoneNumber: '+15555550199', verifier: makeFakeVerifier() });
        expect(result).toEqual({ ok: true, value: { confirmationId: 'vid-link' } });
        // Uses the state-preserving link API — NOT signInWithPhoneNumber, which
        // would re-call the API without the Enterprise reCAPTCHA token (400 in
        // ENFORCE mode). No confirm() is called here either.
        expect(authService.linkWithPhoneNumber).toHaveBeenCalled();
        expect(authService.signInWithPhoneNumber).not.toHaveBeenCalled();
    });

    it('confirmLinkPhone confirms the OTP + emits the updated state', async () => {
        const { adapter, authService } = makeHarness();
        // Signed in with no phone yet.
        const user = makeFakeUser({ phoneNumber: null });
        authService.emit(user);
        // confirm() resolves with the post-link user (now with a phone).
        const linkedUser = makeFakeUser({ phoneNumber: '+15555550199' });
        const confirmation = fakeConfirmation('vid-link', linkedUser);
        vi.mocked(authService.linkWithPhoneNumber).mockResolvedValue(confirmation);
        // Seed the pending confirmation through linkPhone (the only way in).
        await adapter.linkPhone({ phoneNumber: '+15555550199', verifier: makeFakeVerifier() });

        const seen: AuthState[] = [];
        adapter.subscribe((s) => seen.push(s));

        const result = await adapter.confirmLinkPhone({ confirmationId: 'vid-link', code: '123456' });
        expect(result).toEqual({ ok: true, value: undefined });
        expect(confirmation.confirm).toHaveBeenCalledWith('123456');
        // Firebase doesn't fire onAuthStateChanged on a link — the adapter
        // emits the transition itself so subscribers see the new phone.
        expect(adapter.getState()).toEqual({
            status: 'signed-in',
            user: { uid: 'user-1', phoneNumber: '+15555550199' },
        });
        expect(seen.at(-1)).toEqual({
            status: 'signed-in',
            user: { uid: 'user-1', phoneNumber: '+15555550199' },
        });
    });

    it('confirmLinkPhone returns invalid-credential(token) for an unknown confirmationId', async () => {
        const { adapter, authService } = makeHarness();
        authService.emit(makeFakeUser());
        const result = await adapter.confirmLinkPhone({ confirmationId: 'no-such-handle', code: '123456' });
        expect(result).toEqual({ ok: false, error: { code: 'invalid-credential', which: 'token' } });
    });

    it('confirmLinkPhone returns session-lost when the user vanished after linkPhone', async () => {
        const { adapter, authService } = makeHarness();
        authService.emit(makeFakeUser());
        const confirmation = fakeConfirmation('vid-link');
        vi.mocked(authService.linkWithPhoneNumber).mockResolvedValue(confirmation);
        await adapter.linkPhone({ phoneNumber: '+15555550199', verifier: makeFakeVerifier() });

        // Session vanishes between linkPhone and confirm.
        authService.emit(null);

        const result = await adapter.confirmLinkPhone({ confirmationId: 'vid-link', code: '123456' });
        expect(result).toEqual({ ok: false, error: { code: 'session-lost' } });
        expect(confirmation.confirm).not.toHaveBeenCalled();
    });

    it('confirmLinkPhone returns session-lost when the active user changed after linkPhone', async () => {
        const { adapter, authService } = makeHarness();
        authService.emit(makeFakeUser({ uid: 'user-1' }));
        const confirmation = fakeConfirmation('vid-link');
        vi.mocked(authService.linkWithPhoneNumber).mockResolvedValue(confirmation);
        await adapter.linkPhone({ phoneNumber: '+15555550199', verifier: makeFakeVerifier() });

        // A DIFFERENT user is now active (e.g. account switch in another tab) —
        // linking must not bind the phone to the wrong account.
        authService.emit(makeFakeUser({ uid: 'user-2' }));

        const result = await adapter.confirmLinkPhone({ confirmationId: 'vid-link', code: '123456' });
        expect(result).toEqual({ ok: false, error: { code: 'session-lost' } });
        expect(confirmation.confirm).not.toHaveBeenCalled();
    });

    it('confirmLinkPhone maps a wrong OTP to invalid-credential(code)', async () => {
        const { adapter, authService } = makeHarness();
        authService.emit(makeFakeUser());
        const confirmation = fakeConfirmation('vid-link');
        vi.mocked(confirmation.confirm).mockRejectedValue(
            Object.assign(new Error('bad code'), { code: 'auth/invalid-verification-code' }),
        );
        vi.mocked(authService.linkWithPhoneNumber).mockResolvedValue(confirmation);
        await adapter.linkPhone({ phoneNumber: '+15555550199', verifier: makeFakeVerifier() });

        const result = await adapter.confirmLinkPhone({ confirmationId: 'vid-link', code: '000000' });
        expect(result).toEqual({ ok: false, error: { code: 'invalid-credential', which: 'code' } });
    });
});
