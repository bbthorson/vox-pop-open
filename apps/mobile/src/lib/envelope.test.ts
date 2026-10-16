import { describe, it, expect } from 'vitest';
import { ApiError } from './api-error';
import { isSuccessEnvelope, unwrapEnvelope } from './envelope';

/**
 * `envelope.ts` is a deliberate mirror of `apps/web/src/lib/api/envelope.ts`
 * (recorded as such in specs/architecture.md). It is the single place every BFF
 * response passes through, so a wrong answer here doesn't fail loudly — it hands
 * the UI `undefined` and the screen renders empty. These tests pin the four
 * throw cases the doc comment promises, because "empty inbox" and "the server
 * returned a shape we don't understand" must not look the same.
 */
describe('isSuccessEnvelope', () => {
    it('accepts the standard success envelope', () => {
        expect(isSuccessEnvelope({ success: true, data: { items: [] } })).toBe(true);
    });

    it('accepts a success envelope whose data is falsy', () => {
        // `GET /users/me` returns `{ success: true, data: null }` for a signed-in
        // user with no profile yet — that is the onboarding signal, not an error.
        expect(isSuccessEnvelope({ success: true, data: null })).toBe(true);
    });

    it('rejects an error envelope', () => {
        expect(
            isSuccessEnvelope({ success: false, error: { message: 'nope' }, requestId: 'r1' }),
        ).toBe(false);
    });

    it('rejects success: true with no data field', () => {
        expect(isSuccessEnvelope({ success: true })).toBe(false);
    });

    it('rejects truthy-but-not-true success values', () => {
        // Guards against a `success === 'true'` string slipping through a proxy.
        expect(isSuccessEnvelope({ success: 'true', data: 1 })).toBe(false);
        expect(isSuccessEnvelope({ success: 1, data: 1 })).toBe(false);
    });

    it('rejects non-objects', () => {
        for (const body of [null, undefined, 'ok', 42, true]) {
            expect(isSuccessEnvelope(body)).toBe(false);
        }
    });
});

describe('unwrapEnvelope', () => {
    it('returns data from a success envelope', () => {
        expect(unwrapEnvelope<{ id: string }>({ success: true, data: { id: 'p1' } })).toEqual({
            id: 'p1',
        });
    });

    it('returns null data rather than throwing', () => {
        // The not-yet-onboarded case again: null is a payload, not a failure.
        expect(unwrapEnvelope({ success: true, data: null })).toBeNull();
    });

    it('returns the whole paginated payload, cursor included', () => {
        // `nextCursor` is nested inside `data`, not a sibling of `success` —
        // unwrapping to `items` alone would silently break pagination.
        const page = { items: [{ id: 'r1' }], nextCursor: 'cur-2' };
        expect(unwrapEnvelope({ success: true, data: page })).toEqual(page);
    });

    it('surfaces the server message from an error envelope', () => {
        expect(() =>
            unwrapEnvelope({
                success: false,
                error: { message: 'Prompt not found', code: 'not_found' },
                requestId: 'req-1',
            }),
        ).toThrow('Prompt not found');
    });

    it('falls back to a generic message when error.message is missing or not a string', () => {
        for (const error of [undefined, null, {}, { message: 42 }, 'boom']) {
            expect(() => unwrapEnvelope({ success: false, error })).toThrow(
                'API returned success: false',
            );
        }
    });

    it('throws on a body with no success field', () => {
        expect(() => unwrapEnvelope({ items: [] })).toThrow(/missing 'success' field/);
    });

    it("throws on success: true with no data field", () => {
        expect(() => unwrapEnvelope({ success: true })).toThrow(/missing 'data' field/);
    });

    it('throws on non-object bodies', () => {
        expect(() => unwrapEnvelope('<!doctype html>')).toThrow(/non-object body: string/);
        expect(() => unwrapEnvelope(null)).toThrow(/non-object body: object/);
    });

    it('always throws ApiError with status 500', () => {
        // 500, not the transport status: the HTTP request already succeeded, so
        // what failed is the response shape. Callers branch on `status`.
        for (const body of [null, {}, { success: false }, { success: true }]) {
            let thrown: unknown;
            try {
                unwrapEnvelope(body);
            } catch (err) {
                thrown = err;
            }
            expect(thrown).toBeInstanceOf(ApiError);
            expect((thrown as ApiError).status).toBe(500);
            expect((thrown as ApiError).name).toBe('ApiError');
        }
    });
});
