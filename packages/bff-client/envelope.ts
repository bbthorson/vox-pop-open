/**
 * The web tier's binding of the shared response-envelope unwrap.
 *
 * The contract, the four failure modes and the reasoning all live in
 * `shared/types/envelope` — see that module for why. What is left here is the
 * one thing that is genuinely web's: which error gets thrown. `ApiError` from
 * `./client` carries the envelope's `code` and `feature` alongside the status,
 * which a tier-gate upsell needs and mobile's leaf error has no use for.
 *
 * `isSuccessEnvelope` is re-exported unchanged so existing import sites — and
 * the tests that pin them — keep working against `@vox-pop/bff-client/envelope`.
 */

import { unwrapEnvelopeWith, isSuccessEnvelope } from 'shared/types/envelope';
import { ApiError } from './client';

export { isSuccessEnvelope };

/**
 * Unwrap a BFF response body, throwing `ApiError` on any non-standard shape.
 *
 * Note the argument order flip: `ApiError` is `(status, message)` here and
 * `(message, status)` on mobile. Pinning that difference in this adapter — one
 * line, in one place — is exactly what the shared module exists to make safe.
 */
export function unwrapEnvelope<T>(body: unknown): T {
    return unwrapEnvelopeWith<T>(body, (message, status) => new ApiError(status, message));
}
