/**
 * Standard core-api response envelope.
 *
 * Per the envelope-standardization plan (see `specs/api-ledger.md` after
 * the audit lands), every core-api endpoint returns one of:
 *
 *   - Success: `{ success: true, data: T }`
 *   - Failure: `{ status: 'error', message: string, requestId: string, ...details }`
 *
 * The success envelope's `data` holds the entire payload — for paginated
 * endpoints, `data` is `{ items: T[], nextCursor: string | null }` (the
 * cursor is nested inside `data`, NOT a sibling of `success`). This
 * keeps the helper signature uniform: every endpoint unwraps to its
 * `data` and that's whatever the endpoint returns.
 *
 * For now the error path uses the legacy `{ status: 'error', ... }`
 * shape — symmetric `{ success: false, error: {...} }` lands in Phase 4
 * of the envelope-standardization migration. `unwrapEnvelope` treats
 * any body where `success !== true` as an error.
 */

import { ApiError } from './client';

/**
 * Type guard for the standard success envelope. Narrows `unknown` to
 * `{ success: true; data: unknown }` when present, so callers (or the
 * unwrap helper) can safely access `.data`.
 */
export function isSuccessEnvelope(body: unknown): body is { success: true; data: unknown } {
    return (
        typeof body === 'object' &&
        body !== null &&
        'success' in body &&
        (body as { success: unknown }).success === true &&
        'data' in body
    );
}

/**
 * Unwrap a core-api response body. Returns `data` when the body is the
 * standard `{ success: true, data: T }` shape; throws an `ApiError`
 * otherwise.
 *
 * Throw conditions (all surface as `ApiError` so call sites can branch
 * structurally — `err instanceof ApiError && err.status === 500`):
 *
 *   - Body is not an object (string, null, undefined, array). Caller
 *     probably hit a non-JSON endpoint or an unwrapped raw body.
 *   - Body lacks a `success` field. Endpoint isn't on the standard
 *     envelope yet — caller needs to either migrate the endpoint or
 *     use the bare `.get/post/...` methods until then.
 *   - `success: false`. Future error shape; will land with the Phase 4
 *     error-envelope unification.
 *   - `success: true` but missing `data`. Shouldn't happen if the
 *     endpoint is properly migrated; surfaces as a 500 to flag the
 *     mismatch loudly.
 *
 * Status code on the thrown error is 500 because the HTTP layer already
 * succeeded (`fetch`'s `res.ok` was true at the call site); the issue
 * is shape, not transport.
 */
export function unwrapEnvelope<T>(body: unknown): T {
    if (typeof body !== 'object' || body === null) {
        throw new ApiError(
            500,
            `API returned non-object body: ${typeof body}`,
        );
    }
    if (!('success' in body)) {
        throw new ApiError(
            500,
            `API response missing 'success' field — endpoint not on standard envelope?`,
        );
    }
    if ((body as { success: unknown }).success !== true) {
        // The legacy error shape carries the message under `message`. Read
        // it defensively so error rendering at the call site is useful.
        const message =
            'message' in body && typeof (body as { message: unknown }).message === 'string'
                ? (body as { message: string }).message
                : 'API returned success: false';
        throw new ApiError(500, message);
    }
    if (!('data' in body)) {
        throw new ApiError(
            500,
            `API success response missing 'data' field`,
        );
    }
    return (body as { data: T }).data;
}
