/**
 * The response envelope, unwrapped — one implementation for every client.
 *
 * Every `apps/vox-pop-api` endpoint returns one of two shapes:
 *
 *   - Success: `{ success: true, data: T }`
 *   - Failure: `{ success: false, error: { message, code? }, requestId }`
 *
 * For paginated endpoints `data` is `{ items: T[], nextCursor: string | null }`
 * — the cursor is nested inside `data`, NOT a sibling of `success`. That keeps
 * the helper signature uniform: every response unwraps to its `data`, and
 * that's whatever the endpoint returns.
 *
 * **Why this is here and not in each client.** `packages/bff-client` and
 * `apps/mobile/src/lib` each carried a hand-written copy of the function below.
 * They agreed on behaviour — and disagreed on their error constructor's
 * argument order (`ApiError(status, message)` vs `ApiError(message, status)`),
 * which is the kind of near-miss that makes a merge between them silently
 * wrong. This is the single most load-bearing function on either client: it is
 * the point every BFF response passes through, and a wrong answer here renders
 * as an empty screen rather than an error. It should have exactly one
 * definition, and the envelope contract it encodes is a server contract, which
 * puts it next to the schemas that describe the rest of that contract.
 *
 * **The error type stays with each client.** They are genuinely different:
 * bff-client's `ApiError` carries `code` and `feature` for tier-gate upsells,
 * mobile's is a two-field leaf that exists to break an import cycle. So the
 * caller injects one — see {@link EnvelopeErrorFactory} — rather than this
 * module owning a third.
 */

/**
 * Builds the error this unwrap throws.
 *
 * Always called with status 500, and deliberately so: the HTTP layer already
 * succeeded (`fetch`'s `res.ok` was true at the call site), so the problem is
 * the *shape* of the body, not the transport. The status is passed anyway so
 * the factory can stay the client's ordinary error constructor rather than a
 * special-cased one.
 */
export type EnvelopeErrorFactory = (message: string, status: number) => Error;

/**
 * Type guard for the standard success envelope. Narrows `unknown` to
 * `{ success: true; data: unknown }` when present, so callers (or the unwrap
 * helper) can safely reach `.data`.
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
 * Unwrap a BFF response body. Returns `data` when the body is the standard
 * `{ success: true, data: T }` shape; throws the injected error otherwise.
 *
 * Throw conditions — all four surface as the caller's own error type, so call
 * sites can keep branching structurally (`err instanceof ApiError && err.status === 500`):
 *
 *   - **Body is not an object** (string, null, undefined). The caller probably
 *     hit a non-JSON endpoint, or one returning an unwrapped raw body.
 *   - **Body lacks a `success` field.** The endpoint isn't on the standard
 *     envelope — either migrate it or use the bare `.get/.post` methods until
 *     it is.
 *   - **`success: false`.** The error envelope; surfaces `body.error.message`
 *     when there is one. Read defensively, so error rendering at the call site
 *     is still useful on a partially malformed body.
 *   - **`success: true` with no `data`.** A shape mismatch; surfaced loudly
 *     rather than returned as `undefined`, which would render as an empty
 *     screen.
 *
 * Note an array passes the first check (arrays are objects) and is caught by
 * the second — it has no `success` field.
 */
export function unwrapEnvelopeWith<T>(body: unknown, createError: EnvelopeErrorFactory): T {
    if (typeof body !== 'object' || body === null) {
        throw createError(`API returned non-object body: ${typeof body}`, 500);
    }
    if (!('success' in body)) {
        throw createError(
            `API response missing 'success' field — endpoint not on standard envelope?`,
            500,
        );
    }
    if ((body as { success: unknown }).success !== true) {
        const errField = (body as { error?: unknown }).error;
        const message =
            errField !== null &&
            typeof errField === 'object' &&
            'message' in errField &&
            typeof (errField as { message: unknown }).message === 'string'
                ? (errField as { message: string }).message
                : 'API returned success: false';
        throw createError(message, 500);
    }
    if (!('data' in body)) {
        throw createError(`API success response missing 'data' field`, 500);
    }
    return (body as { data: T }).data;
}
