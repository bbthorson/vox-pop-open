import { describe, it, expect } from 'vitest';
import type {
    AuthState,
    SignInOptions,
    ConfirmSignInOptions,
} from '@vox-pop/core/ports/auth-port';
import { StubAuthAdapter, stubAuthAdapter } from './stub-adapter';

// Properly-typed sample arguments — the stub ignores them, but passing
// real values keeps the calls type-safe without any `as any` casts.
const SAMPLE_SIGN_IN: SignInOptions = {
    method: 'firebase-phone',
    phoneNumber: '+15555550100',
    verifier: { verify: async () => 'token', clear: () => {} },
};
const SAMPLE_CONFIRM: ConfirmSignInOptions = {
    method: 'firebase-phone',
    confirmationId: 'vid-stub',
    code: '123456',
};

/**
 * Unit tests for the Step 3 `StubAuthAdapter`
 * (`specs/drafts/auth-finalization-plan.md` § Phase A, Step 3).
 *
 * The stub is the no-auth `AuthPort` for anonymous routes: it commits
 * immediately to `signed-out` and fails every fallible call with a typed
 * `not-signed-in` error — never a throw.
 */

describe('StubAuthAdapter — reactive state', () => {
    it('getState always reports signed-out', () => {
        expect(stubAuthAdapter.getState()).toEqual({ status: 'signed-out' });
    });

    it('subscribe fires once immediately with signed-out, then never again', () => {
        const seen: AuthState[] = [];
        const unsubscribe = stubAuthAdapter.subscribe((s) => seen.push(s));
        expect(seen).toEqual([{ status: 'signed-out' }]);
        // No transitions ever; the unsubscribe is a safe no-op.
        expect(() => unsubscribe()).not.toThrow();
        expect(seen).toHaveLength(1);
    });

    it('whenReady resolves ok(signed-out) immediately (no hydration wait)', async () => {
        const result = await stubAuthAdapter.whenReady();
        expect(result).toEqual({ ok: true, value: { status: 'signed-out' } });
    });
});

describe('StubAuthAdapter — fallible calls reject with not-signed-in', () => {
    it('getToken returns err(not-signed-in)', async () => {
        expect(await stubAuthAdapter.getToken()).toEqual({
            ok: false,
            error: { code: 'not-signed-in' },
        });
    });

    it('getRecaptchaVerifier returns err(not-signed-in)', async () => {
        expect(await stubAuthAdapter.getRecaptchaVerifier()).toEqual({
            ok: false,
            error: { code: 'not-signed-in' },
        });
    });

    it('signIn returns err(not-signed-in)', async () => {
        expect(await stubAuthAdapter.signIn(SAMPLE_SIGN_IN)).toEqual({
            ok: false,
            error: { code: 'not-signed-in' },
        });
    });

    it('confirmSignIn returns err(not-signed-in)', async () => {
        expect(await stubAuthAdapter.confirmSignIn(SAMPLE_CONFIRM)).toEqual({
            ok: false,
            error: { code: 'not-signed-in' },
        });
    });

    it('signOut returns err(not-signed-in)', async () => {
        expect(await stubAuthAdapter.signOut()).toEqual({
            ok: false,
            error: { code: 'not-signed-in' },
        });
    });

    it('isEmailSignInLink returns false (no email-link concept)', () => {
        expect(stubAuthAdapter.isEmailSignInLink('https://app.example.com/finish?oobCode=x')).toBe(false);
    });

    it('linkPhone returns err(not-signed-in)', async () => {
        expect(
            await stubAuthAdapter.linkPhone({
                phoneNumber: '+15555550100',
                verifier: { verify: async () => 't', clear: () => {} },
            }),
        ).toEqual({ ok: false, error: { code: 'not-signed-in' } });
    });

    it('confirmLinkPhone returns err(not-signed-in)', async () => {
        expect(
            await stubAuthAdapter.confirmLinkPhone({ confirmationId: 'vid', code: '123456' }),
        ).toEqual({ ok: false, error: { code: 'not-signed-in' } });
    });
});

describe('StubAuthAdapter — singleton', () => {
    it('exposes a shared INSTANCE that the convenience export points at', () => {
        expect(stubAuthAdapter).toBe(StubAuthAdapter.INSTANCE);
    });

    it('never throws on any method (the old throwing-proxy trap is gone)', async () => {
        const adapter = new StubAuthAdapter();
        expect(() => adapter.getState()).not.toThrow();
        expect(() => adapter.subscribe(() => {})).not.toThrow();
        // Every fallible method resolves rather than rejecting/throwing.
        await expect(adapter.whenReady()).resolves.toBeDefined();
        await expect(adapter.getToken()).resolves.toBeDefined();
        await expect(adapter.getRecaptchaVerifier()).resolves.toBeDefined();
        await expect(adapter.signIn(SAMPLE_SIGN_IN)).resolves.toBeDefined();
        await expect(adapter.confirmSignIn(SAMPLE_CONFIRM)).resolves.toBeDefined();
        await expect(adapter.signOut()).resolves.toBeDefined();
    });
});
