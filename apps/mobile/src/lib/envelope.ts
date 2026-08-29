/**
 * The device's binding of the shared response-envelope unwrap.
 *
 * The contract, the four failure modes and the reasoning all live in
 * `@vox-pop/shared/types/envelope` — see that module for why it is not written
 * twice. What is left here is the one thing that is genuinely mobile's: which
 * error gets thrown. `ApiError` is the leaf type `api-client.ts` also throws,
 * so every failure a caller can see — transport or shape — arrives as one type
 * with one `status` field.
 *
 * Its constructor is `(message, status)`, the opposite of bff-client's
 * `(status, message)`. That divergence is why the unwrap itself is no longer
 * copied between the two: it now exists once, and each side states its own
 * argument order in one line.
 */

import { unwrapEnvelopeWith, isSuccessEnvelope } from '@vox-pop/shared/types/envelope';
import { ApiError } from './api-error';

export { isSuccessEnvelope };

export function unwrapEnvelope<T>(body: unknown): T {
    return unwrapEnvelopeWith<T>(body, (message, status) => new ApiError(message, status));
}
