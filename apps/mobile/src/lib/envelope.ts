import { ApiError } from './api-client';

/**
 * Standard core-api response envelope (mobile-side mirror of
 * `apps/web/src/lib/api/envelope.ts`).
 *
 * Per the envelope-standardization plan, every core-api endpoint returns
 * one of:
 *   - Success: `{ success: true, data: T }`
 *   - Failure: `{ success: false, error: { message, code? }, requestId }`
 *
 * For paginated endpoints, `data` is `{ items: T[], nextCursor: string | null }`
 * (cursor nested inside `data`, not a sibling of `success`). One mental
 * model: every response unwraps to its `data` and that's the payload.
 */

/**
 * Type guard for the standard success envelope.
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
 * Unwrap a core-api response body. Returns `data` on the standard
 * envelope; throws `ApiError(500, ...)` on every other shape.
 *
 * Throws cover four cases:
 *   - Body is not an object (string, null, undefined, array).
 *   - Missing `success` field — endpoint not on the standard envelope.
 *   - `success: false` — uses the body's `error.message` if present.
 *   - `success: true` but missing `data` — shape mismatch.
 *
 * Status code is 500 because HTTP transport already succeeded; the issue
 * is the response shape.
 */
export function unwrapEnvelope<T>(body: unknown): T {
    if (typeof body !== 'object' || body === null) {
        throw new ApiError(`API returned non-object body: ${typeof body}`, 500);
    }
    if (!('success' in body)) {
        throw new ApiError(
            `API response missing 'success' field — endpoint not on standard envelope?`,
            500,
        );
    }
    if ((body as { success: unknown }).success !== true) {
        // Phase 4 error envelope: message is under `error.message`.
        const errField = (body as { error?: unknown }).error;
        const message =
            errField !== null &&
            typeof errField === 'object' &&
            'message' in errField &&
            typeof (errField as { message: unknown }).message === 'string'
                ? (errField as { message: string }).message
                : 'API returned success: false';
        throw new ApiError(message, 500);
    }
    if (!('data' in body)) {
        throw new ApiError(`API success response missing 'data' field`, 500);
    }
    return (body as { data: T }).data;
}
