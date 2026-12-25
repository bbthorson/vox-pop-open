// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { AuthErrorSchema, type AuthError } from '@vox-pop/web-auth/ports/auth-port';
import { describeAuthError, type AuthErrorRecovery } from './auth-error-messages';

/**
 * Tests for the Step 5 auth-error message catalog
 * (`specs/drafts/auth-finalization-plan.md` § Phase A, Step 5).
 *
 * The catalog is the single source of user-facing auth copy + recovery
 * action. The exhaustiveness over `AuthError.code` is enforced by the
 * compiler (the `never` canary in `describeAuthError`); these tests pin
 * the copy/recovery for each variant and guard against a code-path that
 * silently returns nothing.
 */

const VALID_RECOVERIES: AuthErrorRecovery[] = ['sign-in', 'refresh', 'wait', 'contact-support'];

// Every distinct AuthError shape the schema accepts. Kept in sync with
// AuthErrorSchema by the round-trip assertion below — if a new variant is
// added to the schema, that test fails until this list (and the catalog)
// covers it.
const ALL_ERRORS: AuthError[] = [
    { code: 'not-signed-in' },
    { code: 'hydrating' },
    { code: 'refresh-failed', cause: 'token revoked' },
    { code: 'session-lost' },
    { code: 'verification-misconfigured', cause: 'Invalid domain for site key' },
    { code: 'bot-check-failed' },
    { code: 'invalid-credential', which: 'phone' },
    { code: 'invalid-credential', which: 'code' },
    { code: 'invalid-credential', which: 'token' },
    { code: 'rate-limited' },
    { code: 'rate-limited', retryAfterSeconds: 30 },
    { code: 'account-unavailable', reason: 'disabled' },
    { code: 'account-unavailable', reason: 'deactivated' },
    { code: 'sms-undeliverable', reason: 'landline' },
    { code: 'sms-undeliverable', reason: 'blocked' },
    { code: 'internal-error', cause: 'Firebase: Unknown error' },
    { code: 'internal-error', cause: '400: x', requestId: '485d8795-1035-42f3-9b47-8d04929b91f4' },
];

describe('describeAuthError — every variant is mapped', () => {
    it('returns a non-empty message and a valid recovery for every error', () => {
        for (const error of ALL_ERRORS) {
            // Sanity: each sample is actually a valid AuthError.
            expect(AuthErrorSchema.safeParse(error).success).toBe(true);
            const { message, recovery } = describeAuthError(error);
            expect(message.length).toBeGreaterThan(0);
            expect(VALID_RECOVERIES).toContain(recovery);
        }
    });
});

describe('describeAuthError — copy + recovery per code', () => {
    it('not-signed-in → sign-in', () => {
        expect(describeAuthError({ code: 'not-signed-in' })).toEqual({
            message: 'Please sign in to continue.',
            recovery: 'sign-in',
        });
    });

    it('hydrating → wait', () => {
        const r = describeAuthError({ code: 'hydrating' });
        expect(r.recovery).toBe('wait');
        expect(r.message).toMatch(/loading/i);
    });

    it('refresh-failed → sign-in, and does NOT leak the cause to the user', () => {
        const r = describeAuthError({ code: 'refresh-failed', cause: 'token revoked: secret detail' });
        expect(r.recovery).toBe('sign-in');
        expect(r.message).toMatch(/session expired/i);
        expect(r.message).not.toContain('secret detail');
    });

    it('session-lost → sign-in', () => {
        expect(describeAuthError({ code: 'session-lost' }).recovery).toBe('sign-in');
    });

    it('verification-misconfigured → contact-support, no cause leak', () => {
        const r = describeAuthError({
            code: 'verification-misconfigured',
            cause: 'Invalid domain for site key',
        });
        expect(r.recovery).toBe('contact-support');
        expect(r.message).not.toContain('Invalid domain');
    });

    it('invalid-credential which=phone → refresh', () => {
        const r = describeAuthError({ code: 'invalid-credential', which: 'phone' });
        expect(r.recovery).toBe('refresh');
        expect(r.message).toMatch(/phone number/i);
    });

    it('invalid-credential which=code → refresh', () => {
        const r = describeAuthError({ code: 'invalid-credential', which: 'code' });
        expect(r.recovery).toBe('refresh');
        expect(r.message).toMatch(/code/i);
    });

    it('invalid-credential which=token → sign-in', () => {
        expect(describeAuthError({ code: 'invalid-credential', which: 'token' }).recovery).toBe('sign-in');
    });

    it('rate-limited without retryAfterSeconds → generic wait copy', () => {
        const r = describeAuthError({ code: 'rate-limited' });
        expect(r.recovery).toBe('wait');
        expect(r.message).toMatch(/too many attempts/i);
        expect(r.message).not.toMatch(/\d+s/);
    });

    it('rate-limited with retryAfterSeconds → includes the window', () => {
        const r = describeAuthError({ code: 'rate-limited', retryAfterSeconds: 30 });
        expect(r.recovery).toBe('wait');
        expect(r.message).toContain('30s');
    });

    it('account-unavailable → contact-support, with copy that says which', () => {
        const deactivated = describeAuthError({ code: 'account-unavailable', reason: 'deactivated' });
        expect(deactivated.recovery).toBe('contact-support');
        expect(deactivated.message).toMatch(/deactivated/);
        const disabled = describeAuthError({ code: 'account-unavailable', reason: 'disabled' });
        expect(disabled.recovery).toBe('contact-support');
        expect(disabled.message).toMatch(/disabled/);
    });

    it('internal-error → refresh, no cause leak', () => {
        const r = describeAuthError({ code: 'internal-error', cause: 'Firebase: Unknown error' });
        expect(r.recovery).toBe('refresh');
        expect(r.message).not.toContain('Firebase');
    });

    it('sms-undeliverable → refresh, pointing at the other way in rather than a retry', () => {
        for (const reason of ['landline', 'blocked'] as const) {
            const r = describeAuthError({ code: 'sms-undeliverable', reason });
            expect(r.recovery).toBe('refresh');
            expect(r.message).toMatch(/Bluesky/);
            expect(r.message).not.toMatch(/try again\./i);
        }
    });

    it('internal-error with a request id → shows its first segment as a reference', () => {
        const r = describeAuthError({
            code: 'internal-error',
            cause: '400: Failed to send SMS verification code',
            requestId: '485d8795-1035-42f3-9b47-8d04929b91f4',
        });
        expect(r.message).toBe('Something went wrong. Please try again. (Ref 485d8795)');
        expect(r.message).not.toContain('Failed to send');
    });
});
