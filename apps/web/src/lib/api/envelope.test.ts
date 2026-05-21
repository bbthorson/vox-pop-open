import { describe, it, expect } from 'vitest';
import { unwrapEnvelope, isSuccessEnvelope } from './envelope';
import { ApiError } from './client';

/**
 * Tests for the standard core-api success envelope unwrap + type guard.
 * Covers happy path, every failure mode, and the `data: undefined` /
 * `data: null` edge cases.
 */

describe('isSuccessEnvelope', () => {
    it('returns true for the standard shape', () => {
        expect(isSuccessEnvelope({ success: true, data: 'anything' })).toBe(true);
        expect(isSuccessEnvelope({ success: true, data: null })).toBe(true);
        expect(isSuccessEnvelope({ success: true, data: 0 })).toBe(true);
        expect(isSuccessEnvelope({ success: true, data: { nested: true } })).toBe(true);
    });

    it('returns false on non-objects', () => {
        expect(isSuccessEnvelope(null)).toBe(false);
        expect(isSuccessEnvelope(undefined)).toBe(false);
        expect(isSuccessEnvelope('string')).toBe(false);
        expect(isSuccessEnvelope(42)).toBe(false);
        // Note: arrays ARE objects in JS, but they lack `success`. The
        // guard short-circuits before the field check matters.
        expect(isSuccessEnvelope([1, 2, 3])).toBe(false);
    });

    it('returns false when `success` is missing or falsy', () => {
        expect(isSuccessEnvelope({ data: 'x' })).toBe(false);
        expect(isSuccessEnvelope({ success: false, data: 'x' })).toBe(false);
        expect(isSuccessEnvelope({ success: 'truthy-but-not-true', data: 'x' })).toBe(false);
    });

    it('returns false when `data` is missing', () => {
        expect(isSuccessEnvelope({ success: true })).toBe(false);
        expect(isSuccessEnvelope({ success: true, payload: 'x' })).toBe(false);
    });
});

describe('unwrapEnvelope', () => {
    it('returns data for the standard shape', () => {
        expect(unwrapEnvelope({ success: true, data: 'payload' })).toBe('payload');
        expect(unwrapEnvelope({ success: true, data: { id: 1 } })).toEqual({ id: 1 });
        expect(unwrapEnvelope({ success: true, data: [1, 2, 3] })).toEqual([1, 2, 3]);
        expect(unwrapEnvelope({ success: true, data: null })).toBe(null);
    });

    it('preserves the type parameter through unwrap', () => {
        interface User {
            id: string;
            name: string;
        }
        const body: unknown = { success: true, data: { id: 'u1', name: 'Alice' } };
        const user = unwrapEnvelope<User>(body);
        // Compile-time check: `user` is `User`. Runtime check on shape.
        expect(user.id).toBe('u1');
        expect(user.name).toBe('Alice');
    });

    it('throws ApiError on non-object body', () => {
        expect(() => unwrapEnvelope('a string')).toThrow(ApiError);
        expect(() => unwrapEnvelope(42)).toThrow(ApiError);
        expect(() => unwrapEnvelope(null)).toThrow(ApiError);
        expect(() => unwrapEnvelope(undefined)).toThrow(ApiError);
    });

    it('throws ApiError when `success` field is missing', () => {
        expect(() => unwrapEnvelope({ data: 'x' })).toThrow(
            /missing 'success' field/,
        );
    });

    it('throws ApiError with body.error.message when success: false', () => {
        let caught: unknown = null;
        try {
            unwrapEnvelope({
                success: false,
                error: { message: 'Validation failed' },
                requestId: 'req-1',
            });
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(ApiError);
        expect((caught as ApiError).message).toBe('Validation failed');
    });

    it('throws ApiError with fallback message when success: false without error.message', () => {
        // Missing `error` field entirely.
        expect(() => unwrapEnvelope({ success: false })).toThrow(/success: false/);
        // `error` present but malformed (not an object with a message).
        expect(() => unwrapEnvelope({ success: false, error: 'legacy-string' })).toThrow(
            /success: false/,
        );
        expect(() => unwrapEnvelope({ success: false, error: { code: 'X' } })).toThrow(
            /success: false/,
        );
    });

    it('throws ApiError when success: true but data missing', () => {
        expect(() => unwrapEnvelope({ success: true })).toThrow(
            /missing 'data' field/,
        );
        expect(() => unwrapEnvelope({ success: true, payload: 'x' })).toThrow(
            /missing 'data' field/,
        );
    });

    it('throws ApiError when success is not literal true', () => {
        // The 'success' field MUST be the literal boolean `true`, not a
        // truthy value. This guards against `success: 1` or
        // `success: 'true'` (the latter is a common JSON-from-template bug).
        expect(() => unwrapEnvelope({ success: 1, data: 'x' })).toThrow(ApiError);
        expect(() => unwrapEnvelope({ success: 'true', data: 'x' })).toThrow(ApiError);
    });

    it('thrown ApiError carries status 500', () => {
        let caught: ApiError | null = null;
        try {
            unwrapEnvelope({ success: false, error: { message: 'nope' }, requestId: 'r' });
        } catch (err) {
            caught = err as ApiError;
        }
        expect(caught).not.toBeNull();
        expect(caught!.status).toBe(500);
    });
});
