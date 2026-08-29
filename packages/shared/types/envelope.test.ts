import { describe, it, expect } from 'vitest';
import { isSuccessEnvelope, unwrapEnvelopeWith } from './envelope';

/**
 * The envelope unwrap, tested once for both clients.
 *
 * `packages/bff-client/envelope.test.ts` and `apps/mobile/src/lib/envelope.test.ts`
 * still exist and still run — they pin each client's *binding* (which error
 * type comes out, and in which argument order), which is the part that differs.
 * The behaviour below is the part that must not.
 */

class TestError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
    }
}
const make = (message: string, status: number) => new TestError(message, status);
const unwrap = <T,>(body: unknown): T => unwrapEnvelopeWith<T>(body, make);

describe('isSuccessEnvelope', () => {
    it('returns true for the standard shape', () => {
        expect(isSuccessEnvelope({ success: true, data: 'anything' })).toBe(true);
        expect(isSuccessEnvelope({ success: true, data: null })).toBe(true);
        expect(isSuccessEnvelope({ success: true, data: 0 })).toBe(true);
    });

    it('returns false on non-objects and on a missing/false success', () => {
        expect(isSuccessEnvelope(null)).toBe(false);
        expect(isSuccessEnvelope(undefined)).toBe(false);
        expect(isSuccessEnvelope('string')).toBe(false);
        // Arrays ARE objects; they're rejected for having no `success`.
        expect(isSuccessEnvelope([1, 2, 3])).toBe(false);
        expect(isSuccessEnvelope({ data: 'x' })).toBe(false);
        expect(isSuccessEnvelope({ success: false, data: 'x' })).toBe(false);
    });

    it('returns false when `data` is absent even on success', () => {
        expect(isSuccessEnvelope({ success: true })).toBe(false);
    });
});

describe('unwrapEnvelopeWith', () => {
    it('returns data on the standard shape', () => {
        expect(unwrap({ success: true, data: { id: 'x' } })).toEqual({ id: 'x' });
    });

    it('returns falsy data rather than treating it as missing', () => {
        expect(unwrap({ success: true, data: null })).toBeNull();
        expect(unwrap({ success: true, data: 0 })).toBe(0);
        expect(unwrap({ success: true, data: '' })).toBe('');
        expect(unwrap({ success: true, data: false })).toBe(false);
    });

    it('unwraps a paginated payload whole — the cursor is inside data', () => {
        expect(unwrap({ success: true, data: { items: [1], nextCursor: 'c' } })).toEqual({
            items: [1],
            nextCursor: 'c',
        });
    });

    it('throws through the injected factory, always at status 500', () => {
        // Transport already succeeded; the body is what is wrong.
        expect(() => unwrap('not json')).toThrow(TestError);
        try {
            unwrap('not json');
        } catch (err) {
            expect((err as TestError).status).toBe(500);
        }
    });

    it('names the failure mode: non-object body', () => {
        expect(() => unwrap(null)).toThrow(/non-object body: object/);
        expect(() => unwrap(undefined)).toThrow(/non-object body: undefined/);
        expect(() => unwrap(42)).toThrow(/non-object body: number/);
    });

    it('names the failure mode: not on the standard envelope', () => {
        expect(() => unwrap({ id: 'x' })).toThrow(/missing 'success' field/);
        // An array reaches the same branch.
        expect(() => unwrap([1, 2])).toThrow(/missing 'success' field/);
    });

    it('surfaces the server message on an error envelope', () => {
        expect(() =>
            unwrap({ success: false, error: { message: 'Prompt not found' }, requestId: 'r' }),
        ).toThrow('Prompt not found');
    });

    it('falls back when the error envelope is itself malformed', () => {
        expect(() => unwrap({ success: false })).toThrow('API returned success: false');
        expect(() => unwrap({ success: false, error: null })).toThrow('API returned success: false');
        expect(() => unwrap({ success: false, error: 'oops' })).toThrow(
            'API returned success: false',
        );
        expect(() => unwrap({ success: false, error: { message: 7 } })).toThrow(
            'API returned success: false',
        );
    });

    it('throws loudly on success with no data rather than returning undefined', () => {
        // Returning undefined here is what renders as a blank screen.
        expect(() => unwrap({ success: true })).toThrow(/missing 'data' field/);
    });
});
